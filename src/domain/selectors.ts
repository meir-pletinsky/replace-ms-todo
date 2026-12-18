import { bucketForDue, compareYmd, ymdFromDue, type DueBucket } from './dates';
import { compareByPosition } from './position';
import { decodeTitle, isImportantTitle } from './title';
import { buildTaskTree, flattenTree, indexByKey } from './tree';
import { taskKey, type TaskList, type TaskRecord } from './types';

export type ViewSort = 'manual' | 'title' | 'due' | 'completion' | 'importance';

export const SORT_OPTIONS: readonly ViewSort[] = [
  'manual',
  'title',
  'due',
  'completion',
  'importance',
];

export function isCompleted(task: TaskRecord): boolean {
  return task.status === 'completed';
}

export function incompleteTasks(tasks: readonly TaskRecord[]): TaskRecord[] {
  return tasks.filter((task) => !isCompleted(task) && !task.deleted);
}

/** Important: incomplete tasks from all fetched lists whose raw title starts with the exact star prefix. */
export function selectImportant(tasks: readonly TaskRecord[]): TaskRecord[] {
  return incompleteTasks(tasks).filter((task) => isImportantTitle(task.title));
}

export interface PlannedGroups {
  overdue: TaskRecord[];
  today: TaskRecord[];
  upcoming: TaskRecord[];
}

function byDueThenPosition(a: TaskRecord, b: TaskRecord): number {
  const da = ymdFromDue(a.due) ?? '';
  const db = ymdFromDue(b.due) ?? '';
  return compareYmd(da, db) || compareByPosition(a, b);
}

/** Planned: incomplete tasks with a due date, grouped against the viewer's local calendar date. */
export function selectPlanned(tasks: readonly TaskRecord[], today: string): PlannedGroups {
  const groups: PlannedGroups = { overdue: [], today: [], upcoming: [] };
  for (const task of incompleteTasks(tasks)) {
    const ymd = ymdFromDue(task.due);
    if (!ymd) continue;
    const bucket: DueBucket = bucketForDue(ymd, today);
    groups[bucket].push(task);
  }
  groups.overdue.sort(byDueThenPosition);
  groups.today.sort(byDueThenPosition);
  groups.upcoming.sort(byDueThenPosition);
  return groups;
}

export interface TaskGroup {
  key: string;
  listId?: string;
  date?: string | null;
  tasks: TaskRecord[];
}

export type AllGrouping = 'list' | 'date';

/** All: incomplete tasks across all lists, grouped by list (in list order) or by due date. */
export function selectAll(
  tasks: readonly TaskRecord[],
  lists: readonly TaskList[],
  grouping: AllGrouping,
): TaskGroup[] {
  const active = incompleteTasks(tasks);
  if (grouping === 'list') {
    const groups: TaskGroup[] = [];
    for (const list of lists) {
      const inList = active.filter((task) => task.listId === list.id);
      if (inList.length === 0) continue;
      const nodes = flattenTree(buildTaskTree(inList));
      groups.push({ key: list.id, listId: list.id, tasks: nodes.map((node) => node.task) });
    }
    return groups;
  }
  const byDate = new Map<string, TaskRecord[]>();
  const noDate: TaskRecord[] = [];
  for (const task of active) {
    const ymd = ymdFromDue(task.due);
    if (!ymd) noDate.push(task);
    else byDate.set(ymd, [...(byDate.get(ymd) ?? []), task]);
  }
  const groups: TaskGroup[] = [...byDate.keys()].sort(compareYmd).map((ymd) => ({
    key: ymd,
    date: ymd,
    tasks: (byDate.get(ymd) ?? []).sort(compareByPosition),
  }));
  if (noDate.length > 0) {
    groups.push({ key: 'no-date', date: null, tasks: noDate.sort(compareByPosition) });
  }
  return groups;
}

/** Completed: completed tasks across all lists, including hidden ones, most recently completed first. */
export function selectCompleted(tasks: readonly TaskRecord[]): TaskRecord[] {
  return tasks
    .filter((task) => isCompleted(task) && !task.deleted)
    .sort(
      (a, b) => (b.completed ?? '').localeCompare(a.completed ?? '') || compareByPosition(a, b),
    );
}

function foldForSearch(value: string, locale: string | undefined): string {
  return value.normalize('NFC').toLocaleLowerCase(locale);
}

export interface SearchOptions {
  includeCompleted?: boolean;
  locale?: string | undefined;
}

/** Search: case-insensitive, locale-aware match against the decoded title and the user's notes. */
export function searchTasks(
  tasks: readonly TaskRecord[],
  query: string,
  options: SearchOptions = {},
): TaskRecord[] {
  const needle = foldForSearch(query.trim(), options.locale);
  if (needle.length === 0) return [];
  return tasks.filter((task) => {
    if (task.deleted) return false;
    if (isCompleted(task) && !options.includeCompleted) return false;
    const haystack = foldForSearch(
      `${decodeTitle(task.title).text}\n${task.notes ?? ''}`,
      options.locale,
    );
    return haystack.includes(needle);
  });
}

/** The tasks of one list as a nested tree in native order. */
export function selectListTree(tasks: readonly TaskRecord[], listId: string) {
  return buildTaskTree(tasks.filter((task) => task.listId === listId && !task.deleted));
}

/** Title of the parent task, for the breadcrumb shown on flat subtask rows outside the List view. */
export function parentTitleOf(
  task: TaskRecord,
  index: ReadonlyMap<string, TaskRecord>,
): string | undefined {
  if (!task.parent) return undefined;
  const parent = index.get(taskKey(task.listId, task.parent));
  return parent ? decodeTitle(parent.title).text : undefined;
}

export { indexByKey };

/** View-only sorting; never changes native order. */
export function sortTasks(
  tasks: readonly TaskRecord[],
  sort: ViewSort,
  locale?: string,
): TaskRecord[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  const copy = tasks.slice();
  switch (sort) {
    case 'manual':
      return copy;
    case 'title':
      return copy.sort(
        (a, b) =>
          collator.compare(decodeTitle(a.title).text, decodeTitle(b.title).text) ||
          compareByPosition(a, b),
      );
    case 'due':
      return copy.sort((a, b) => {
        const da = ymdFromDue(a.due);
        const db = ymdFromDue(b.due);
        if (da && db) return compareYmd(da, db) || compareByPosition(a, b);
        if (da) return -1;
        if (db) return 1;
        return compareByPosition(a, b);
      });
    case 'completion':
      return copy.sort(
        (a, b) => Number(isCompleted(a)) - Number(isCompleted(b)) || compareByPosition(a, b),
      );
    case 'importance':
      return copy.sort(
        (a, b) =>
          Number(isImportantTitle(b.title)) - Number(isImportantTitle(a.title)) ||
          compareByPosition(a, b),
      );
  }
}

/** Counts derived from fetched tasks, kept separate for completed vs. incomplete (spec §4). */
export interface ListCounts {
  incomplete: number;
  completed: number;
}

export function listCounts(tasks: readonly TaskRecord[], listId: string): ListCounts {
  const counts: ListCounts = { incomplete: 0, completed: 0 };
  for (const task of tasks) {
    if (task.listId !== listId || task.deleted) continue;
    if (isCompleted(task)) counts.completed += 1;
    else counts.incomplete += 1;
  }
  return counts;
}
