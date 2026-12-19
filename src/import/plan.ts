import { ymdFromDue } from '../domain/dates';
import { MAX_LIST_NAME_LENGTH } from '../domain/listMarker';
import { encodeTitle, truncateAtCodePoint } from '../domain/title';
import type { ListView, TaskRecord } from '../domain/types';
import type { ReportEntry } from './report';

/** A task ready to be created; `text` never includes the star prefix. */
export interface PlannedTask {
  sourceId: string;
  text: string;
  important: boolean;
  notes?: string;
  /** `YYYY-MM-DD`. */
  due?: string;
  completed: boolean;
  /** One level only: subtasks cannot have subtasks of their own. */
  children: PlannedTask[];
}

export interface PlannedList {
  sourceId: string;
  name: string;
  tasks: PlannedTask[];
  /** Lists such as Microsoft's "Flagged email" are left unticked until the user opts in. */
  skipByDefault?: boolean;
  /** A new Google list created for this one carries the "imported from Microsoft" marker. */
  imported?: boolean;
}

export interface ImportPlan {
  source: 'microsoft' | 'file';
  lists: PlannedList[];
  /** Fidelity notes produced while mapping (truncation, dropped fields, …). */
  report: ReportEntry[];
}

export type ListChoice =
  { mode: 'new'; name: string } | { mode: 'existing'; listId: string } | { mode: 'skip' };

export const UNTITLED = '(untitled)';
export const IMPORTED_SUFFIX = ' (imported)';

export function countTasks(list: PlannedList): { tasks: number; subtasks: number } {
  let subtasks = 0;
  for (const task of list.tasks) subtasks += task.children.length;
  return { tasks: list.tasks.length, subtasks };
}

export function countPlan(plan: ImportPlan): { lists: number; tasks: number } {
  let tasks = 0;
  for (const list of plan.lists) {
    const counts = countTasks(list);
    tasks += counts.tasks + counts.subtasks;
  }
  return { lists: plan.lists.length, tasks };
}

const norm = (value: string): string => value.normalize('NFKC').trim().toLocaleLowerCase();

/** A name that collides with an existing or already planned list gets the "(imported)" suffix. */
export function uniqueListName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(norm));
  const base = truncateAtCodePoint(name.trim() || UNTITLED, MAX_LIST_NAME_LENGTH).value;
  if (!used.has(norm(base))) return base;
  const room = MAX_LIST_NAME_LENGTH - IMPORTED_SUFFIX.length - 8;
  const stem = truncateAtCodePoint(base, room).value;
  let candidate = `${stem}${IMPORTED_SUFFIX}`;
  for (let n = 2; used.has(norm(candidate)); n += 1) {
    candidate = `${stem} (imported ${n})`;
  }
  return candidate;
}

/**
 * Existing lists that look like an earlier import of `name`: the same name, or the name with the
 * "(imported)" suffix `uniqueListName` adds. Lets the preview offer to leave those lists out.
 */
export function findExistingLists(name: string, existing: readonly ListView[]): ListView[] {
  const base = truncateAtCodePoint(name.trim() || UNTITLED, MAX_LIST_NAME_LENGTH).value;
  const stem = norm(
    truncateAtCodePoint(base, MAX_LIST_NAME_LENGTH - IMPORTED_SUFFIX.length - 8).value,
  );
  const numbered = `${stem} (imported `;
  return existing.filter((list) => {
    const title = norm(list.title);
    return (
      title === norm(base) ||
      title === `${stem}${IMPORTED_SUFFIX}` ||
      (title.startsWith(numbered) && /^\d+\)$/.test(title.slice(numbered.length)))
    );
  });
}

/**
 * The list a re-import of `name` most likely repeats: an existing list carrying the "imported from
 * Microsoft" marker whose displayed name equals `name` (trimmed, Unicode-normalised, ignoring
 * case). With several matches the first in list order wins.
 */
export function findImportedMatch(
  name: string,
  existing: readonly ListView[],
): ListView | undefined {
  const key = norm(name);
  return existing.find((list) => list.imported && norm(list.title) === key);
}

/**
 * Default mapping (spec §9.2): a list becomes a new list, unless an imported list of that name
 * already exists, which is then suggested as the destination; skipped-by-default lists stay out.
 */
export function defaultChoices(
  plan: ImportPlan,
  existing: readonly ListView[],
): Record<string, ListChoice> {
  const taken = existing.map((list) => list.title);
  const choices: Record<string, ListChoice> = {};
  for (const list of plan.lists) {
    if (list.skipByDefault) {
      choices[list.sourceId] = { mode: 'skip' };
      continue;
    }
    const match = findImportedMatch(list.name, existing);
    if (match) {
      choices[list.sourceId] = { mode: 'existing', listId: match.id };
      continue;
    }
    const name = uniqueListName(list.name, taken);
    taken.push(name);
    choices[list.sourceId] = { mode: 'new', name };
  }
  return choices;
}

const duplicateKey = (title: string, due: string | null): string => `${title}\u0000${due ?? ''}`;

/**
 * Top-level planned tasks whose raw title and due date match a top-level task already in the
 * destination list (spec §9.2: duplicate warnings). Nothing is ever deleted automatically.
 */
export function findDuplicates(
  list: PlannedList,
  existingTasks: readonly TaskRecord[],
  destinationListId: string,
): Set<string> {
  const known = new Set<string>();
  for (const task of existingTasks) {
    if (task.listId !== destinationListId || task.parent) continue;
    known.add(duplicateKey(task.title, ymdFromDue(task.due)));
  }
  const found = new Set<string>();
  for (const task of list.tasks) {
    if (known.has(duplicateKey(encodeTitle(task.text, task.important), task.due ?? null))) {
      found.add(task.sourceId);
    }
  }
  return found;
}
