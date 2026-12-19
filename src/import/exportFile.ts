import { deadlineToYmd, ymdFromDue } from '../domain/dates';
import { MAX_LIST_NAME_LENGTH, decodeListTitle, sanitizeListName } from '../domain/listMarker';
import { buildTaskTree } from '../domain/tree';
import { decodeTitle, normalizeUserText, truncateAtCodePoint, STAR } from '../domain/title';
import {
  MAX_NOTES_LENGTH,
  MAX_SUBTASKS_PER_TASK,
  MAX_TITLE_LENGTH,
  type ListView,
  type TaskRecord,
} from '../domain/types';
import { toCsv } from './csv';
import { UNTITLED, type ImportPlan, type PlannedList, type PlannedTask } from './plan';
import type { ReportEntry } from './report';

export const EXPORT_FORMAT = 'alttodo-export';
export const EXPORT_VERSION = 1;
/** Upper bounds that keep a hostile or corrupt file from exhausting memory or the user's quota. */
export const MAX_IMPORT_FILE_CHARS = 8_000_000;
export const MAX_IMPORT_LISTS = 2000;
export const MAX_IMPORT_TASKS = 10_000;

export interface ExportedTask {
  id: string;
  parent: string | null;
  /** Position among siblings, zero based; the native `position` string is not exported. */
  order: number;
  /** The raw Google title, including a leading star if the task is important. */
  title: string;
  status: 'needsAction' | 'completed';
  due: string | null;
  notes: string;
  /** Read-only native "must be done by" date; informational and never imported. */
  deadline: string | null;
}

export interface ExportedList {
  id: string;
  /** The list name as the app shows it, without the hidden "imported" marker. */
  title: string;
  /**
   * Whether the Google list carries the hidden imported-from-Microsoft title marker (see
   * `domain/listMarker`). Added after the first release of format v1: files without it are read as
   * `false`, and a title that still starts with the marker is read as imported, so the marker
   * survives export and re-import either way.
   */
  importedFromMicrosoft: boolean;
  tasks: ExportedTask[];
}

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  exportedAt: string;
  lists: ExportedList[];
}

export function buildExport(
  data: { lists: readonly ListView[]; tasks: readonly TaskRecord[] },
  now: Date = new Date(),
): ExportFile {
  const lists = data.lists.map((list): ExportedList => {
    const tasks = data.tasks.filter((task) => task.listId === list.id);
    const exported: ExportedTask[] = [];
    const visit = (nodes: ReturnType<typeof buildTaskTree>, parent: string | null) => {
      nodes.forEach((node, order) => {
        const { task } = node;
        exported.push({
          id: task.id,
          parent,
          order,
          title: task.title,
          status: task.status,
          due: ymdFromDue(task.due),
          notes: task.notes ?? '',
          deadline: deadlineToYmd(task.deadline),
        });
        visit(node.children, task.id);
      });
    };
    visit(buildTaskTree(tasks), null);
    return {
      id: list.id,
      title: list.title,
      importedFromMicrosoft: list.imported,
      tasks: exported,
    };
  });
  return { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: now.toISOString(), lists };
}

export function exportToJson(file: ExportFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** A flat, human-readable table. It is meant for spreadsheets and cannot be re-imported. */
export function exportToCsv(file: ExportFile): string {
  const rows = file.lists.flatMap((list) =>
    list.tasks.map((task) => [
      list.id,
      list.title,
      task.id,
      task.parent,
      task.order,
      task.status,
      task.title,
      task.due,
      task.deadline,
      task.notes,
    ]),
  );
  return toCsv(
    [
      'list_id',
      'list_title',
      'task_id',
      'parent_id',
      'order',
      'status',
      'title',
      'due',
      'deadline',
      'notes',
    ],
    rows,
  );
}

export type ImportFileProblem =
  'too_large' | 'not_json' | 'wrong_format' | 'unsupported_version' | 'invalid' | 'too_many';

export class ImportFileError extends Error {
  constructor(
    readonly problem: ImportFileProblem,
    detail?: string,
  ) {
    super(detail ? `${problem}: ${detail}` : problem);
    this.name = 'ImportFileError';
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

interface RawTask {
  id: string;
  parent: string | null;
  order: number;
  index: number;
  title: string;
  status: 'needsAction' | 'completed';
  due: string | null;
  notes: string;
}

function readTask(value: unknown, where: string, index: number): RawTask {
  if (!isObject(value)) throw new ImportFileError('invalid', where);
  const { id, parent, order, title, status, due, notes } = value;
  if (typeof id !== 'string' || id === '') throw new ImportFileError('invalid', `${where}.id`);
  if (typeof title !== 'string') throw new ImportFileError('invalid', `${where}.title`);
  return {
    id,
    parent: typeof parent === 'string' && parent !== '' ? parent : null,
    order: typeof order === 'number' && Number.isFinite(order) ? order : index,
    index,
    title,
    status: status === 'completed' ? 'completed' : 'needsAction',
    due: typeof due === 'string' ? due : null,
    notes: typeof notes === 'string' ? notes : '',
  };
}

/**
 * Parses and validates an `alttodo-export` v1 file into an import plan. Only native fields are
 * recreated; anything that cannot be represented is reported, never silently dropped.
 */
export function parseExportFile(text: string): ImportPlan {
  if (text.length > MAX_IMPORT_FILE_CHARS) throw new ImportFileError('too_large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ImportFileError('not_json');
  }
  if (!isObject(parsed) || parsed['format'] !== EXPORT_FORMAT) {
    throw new ImportFileError('wrong_format');
  }
  if (parsed['version'] !== EXPORT_VERSION) throw new ImportFileError('unsupported_version');
  const rawLists = parsed['lists'];
  if (!Array.isArray(rawLists)) throw new ImportFileError('invalid', 'lists');
  if (rawLists.length > MAX_IMPORT_LISTS) throw new ImportFileError('too_many');

  const report: ReportEntry[] = [];
  let total = 0;
  const lists = rawLists.map((rawList: unknown, listIndex): PlannedList => {
    const where = `lists[${listIndex}]`;
    if (!isObject(rawList)) throw new ImportFileError('invalid', where);
    const { id, title, importedFromMicrosoft: importedFlag, tasks: rawTasks } = rawList;
    if (!Array.isArray(rawTasks)) throw new ImportFileError('invalid', `${where}.tasks`);
    total += rawTasks.length;
    if (total > MAX_IMPORT_TASKS) throw new ImportFileError('too_many');
    const sourceId = typeof id === 'string' && id !== '' ? id : `list-${listIndex}`;
    const decoded = decodeListTitle(typeof title === 'string' ? title : '');
    let name = sanitizeListName(decoded.name);
    if (name === '') {
      name = UNTITLED;
      report.push({ kind: 'untitled', listId: sourceId, list: name });
    }
    const limited = truncateAtCodePoint(name, MAX_LIST_NAME_LENGTH);
    if (limited.truncated) {
      report.push({ kind: 'truncated_title', listId: sourceId, list: limited.value });
    }
    const tasks = rawTasks.map((raw, index) => readTask(raw, `${where}.tasks[${index}]`, index));
    const planned = planList(sourceId, limited.value, tasks, report);
    if (importedFlag === true || decoded.imported) planned.imported = true;
    return planned;
  });
  return { source: 'file', lists, report };
}

function resolveRoots(
  byId: ReadonlyMap<string, RawTask>,
  base: { listId: string; list: string },
  report: ReportEntry[],
): Map<string, string | null> {
  const roots = new Map<string, string | null>();
  for (const task of byId.values()) {
    const seen = new Set([task.id]);
    let current = task;
    let depth = 0;
    let missing = false;
    let cycle = false;
    while (current.parent !== null) {
      const next = byId.get(current.parent);
      if (!next) {
        missing = true;
        break;
      }
      if (seen.has(next.id)) {
        cycle = true;
        break;
      }
      seen.add(next.id);
      current = next;
      depth += 1;
    }
    if (cycle || depth === 0) {
      roots.set(task.id, null);
      if (cycle || missing) {
        report.push({ ...base, kind: 'missing_parent', task: task.title });
      }
    } else {
      roots.set(task.id, current.id);
      if (depth > 1) report.push({ ...base, kind: 'nested_flattened', task: task.title });
    }
  }
  return roots;
}

function planList(
  sourceId: string,
  name: string,
  rawTasks: readonly RawTask[],
  report: ReportEntry[],
): PlannedList {
  const base = { listId: sourceId, list: name };
  const byId = new Map<string, RawTask>();
  for (const task of rawTasks) {
    if (byId.has(task.id)) {
      report.push({ ...base, kind: 'task_skipped', task: task.title, detail: 'duplicate id' });
    } else byId.set(task.id, task);
  }

  // Google Tasks nests one level: deeper tasks move under their top-level ancestor.
  const rootOf = resolveRoots(byId, base, report);
  const bySiblingOrder = (a: RawTask, b: RawTask) => a.order - b.order || a.index - b.index;
  const all = [...byId.values()];
  const tasks = all
    .filter((task) => rootOf.get(task.id) === null)
    .sort(bySiblingOrder)
    .map((root) => {
      const kids = all.filter((task) => rootOf.get(task.id) === root.id).sort(bySiblingOrder);
      for (const dropped of kids.slice(MAX_SUBTASKS_PER_TASK)) {
        report.push({
          ...base,
          kind: 'task_skipped',
          task: dropped.title,
          detail: 'too many subtasks',
        });
      }
      return mapTask(
        root,
        kids.slice(0, MAX_SUBTASKS_PER_TASK).map((kid) => mapTask(kid, [], base, report)),
        base,
        report,
      );
    });
  return { sourceId, name, tasks };
}

function mapTask(
  raw: RawTask,
  children: PlannedTask[],
  base: { listId: string; list: string },
  report: ReportEntry[],
): PlannedTask {
  const decoded = decodeTitle(raw.title);
  let text = normalizeUserText(decoded.text);
  let important = decoded.important;
  if (text === '') {
    text = UNTITLED;
    important = false;
    report.push({ ...base, kind: 'untitled', task: UNTITLED });
  }
  const room = MAX_TITLE_LENGTH - (important ? STAR.length : 0);
  const title = truncateAtCodePoint(text, room);
  if (title.truncated) report.push({ ...base, kind: 'truncated_title', task: title.value });

  const planned: PlannedTask = {
    sourceId: raw.id,
    text: title.value,
    important,
    completed: raw.status === 'completed',
    children,
  };
  const notes = normalizeUserText(raw.notes);
  if (notes !== '') {
    const limited = truncateAtCodePoint(notes, MAX_NOTES_LENGTH);
    planned.notes = limited.value;
    if (limited.truncated) report.push({ ...base, kind: 'truncated_notes', task: title.value });
  }
  if (raw.due !== null) {
    const ymd = ymdFromDue(raw.due);
    if (ymd !== null) planned.due = ymd;
    else report.push({ ...base, kind: 'invalid_due', task: title.value, detail: raw.due });
  }
  return planned;
}
