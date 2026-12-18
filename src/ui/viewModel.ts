import type { DueBucket } from '../domain/dates';
import { compareByPosition } from '../domain/position';
import {
  indexByKey,
  parentTitleOf,
  searchTasks,
  selectAll,
  selectCompleted,
  selectImportant,
  selectListTree,
  selectPlanned,
  sortTasks,
  type AllGrouping,
  type ViewSort,
} from '../domain/selectors';
import { subtaskProgress, type SubtaskProgress, type TaskNode } from '../domain/tree';
import { decodeTitle } from '../domain/title';
import { taskKey, type TaskList, type TaskRecord } from '../domain/types';

export type View =
  | { kind: 'all' }
  | { kind: 'important' }
  | { kind: 'planned' }
  | { kind: 'completed' }
  | { kind: 'list'; listId: string };

export type SectionHeading =
  | { type: 'none' }
  | { type: 'list'; listId: string }
  | { type: 'date'; ymd: string | null }
  | { type: 'bucket'; bucket: DueBucket }
  | { type: 'completed' };

export interface RowModel {
  task: TaskRecord;
  depth: number;
  /** Parent in the rendered tree; `null` for rows shown at the top level. */
  treeParent: string | null;
  listTitle?: string;
  parentTitle?: string;
  progress?: SubtaskProgress;
}

export interface SectionModel {
  key: string;
  heading: SectionHeading;
  rows: RowModel[];
  /** Rows counted in the heading (top-level rows only for tree sections). */
  count: number;
  /** Completed sections are collapsible and start collapsed. */
  collapsible: boolean;
}

export interface ViewModel {
  sections: SectionModel[];
  total: number;
  searching: boolean;
  /** Drag and the move menu reorder only in the List view in native (manual) order. */
  reorderable: boolean;
}

export interface ViewInput {
  view: View;
  sort: ViewSort;
  grouping: AllGrouping;
  query: string;
  includeCompleted: boolean;
  tasks: readonly TaskRecord[];
  lists: readonly TaskList[];
  today: string;
  locale: string;
}

export function isSearching(query: string): boolean {
  return query.trim().length > 0;
}

export function buildViewModel(input: ViewInput): ViewModel {
  const { view, sort, query, tasks, lists } = input;
  const searching = isSearching(query);
  const listTitles = new Map(lists.map((list) => [list.id, list.title]));
  const listOrder = new Map(lists.map((list, index) => [list.id, index]));
  const index = indexByKey(tasks);
  const progress = subtaskProgress(tasks.filter((task) => !task.deleted));

  const flatRow = (task: TaskRecord, withList: boolean): RowModel => {
    const parentTitle = parentTitleOf(task, index);
    const row: RowModel = { task, depth: 0, treeParent: null };
    const listTitle = listTitles.get(task.listId);
    if (withList && listTitle !== undefined) row.listTitle = listTitle;
    if (parentTitle !== undefined) row.parentTitle = parentTitle;
    const childProgress = progress.get(taskKey(task.listId, task.id));
    if (childProgress) row.progress = childProgress;
    return row;
  };

  // Native order across lists: list order first, then each list's own position order.
  const nativeOrder = (a: TaskRecord, b: TaskRecord) =>
    (listOrder.get(a.listId) ?? Number.MAX_SAFE_INTEGER) -
      (listOrder.get(b.listId) ?? Number.MAX_SAFE_INTEGER) || compareByPosition(a, b);

  const order = (list: readonly TaskRecord[], keepOrder: ViewSort[] = ['manual']) =>
    keepOrder.includes(sort) ? list.slice() : sortTasks(list, sort, input.locale);

  const flatSection = (
    key: string,
    heading: SectionHeading,
    list: readonly TaskRecord[],
    withList: boolean,
  ): SectionModel => ({
    key,
    heading,
    rows: list.map((task) => flatRow(task, withList)),
    count: list.length,
    collapsible: false,
  });

  const treeSection = (
    key: string,
    heading: SectionHeading,
    roots: TaskNode[],
    collapsible: boolean,
  ): SectionModel => {
    let sorted = roots;
    if (sort !== 'manual' && !collapsible) {
      const byId = new Map(roots.map((node) => [node.task.id, node]));
      sorted = sortTasks(
        roots.map((node) => node.task),
        sort,
        input.locale,
      ).flatMap((task) => byId.get(task.id) ?? []);
    }
    const rows: RowModel[] = [];
    const walk = (node: TaskNode, parent: string | null) => {
      const row: RowModel = { task: node.task, depth: node.depth, treeParent: parent };
      const childProgress = progress.get(taskKey(node.task.listId, node.task.id));
      if (childProgress) row.progress = childProgress;
      rows.push(row);
      node.children.forEach((child) => walk(child, node.task.id));
    };
    sorted.forEach((node) => walk(node, null));
    return { key, heading, rows, count: roots.length, collapsible };
  };

  const finish = (sections: SectionModel[], reorderable: boolean): ViewModel => {
    const visible = sections.filter((section) => section.rows.length > 0);
    return {
      sections: visible,
      total: visible.reduce((sum, section) => sum + section.rows.length, 0),
      searching,
      reorderable,
    };
  };

  if (searching) {
    const found = searchTasks(tasks, query, {
      includeCompleted: input.includeCompleted,
      locale: input.locale,
    }).sort(nativeOrder);
    return finish([flatSection('search', { type: 'none' }, order(found), true)], false);
  }

  switch (view.kind) {
    case 'important': {
      const list = selectImportant(tasks).sort(nativeOrder);
      return finish([flatSection('important', { type: 'none' }, order(list), true)], false);
    }
    case 'planned': {
      const groups = selectPlanned(tasks, input.today);
      const buckets: DueBucket[] = ['overdue', 'today', 'upcoming'];
      return finish(
        buckets.map((bucket) =>
          flatSection(bucket, { type: 'bucket', bucket }, order(groups[bucket]), true),
        ),
        false,
      );
    }
    case 'completed': {
      const list = selectCompleted(tasks);
      return finish(
        [flatSection('completed', { type: 'none' }, order(list, ['manual', 'completion']), true)],
        false,
      );
    }
    case 'all': {
      const groups = selectAll(tasks, lists, input.grouping);
      return finish(
        groups.map((group) =>
          flatSection(
            group.key,
            group.listId !== undefined
              ? { type: 'list', listId: group.listId }
              : { type: 'date', ymd: group.date ?? null },
            order(group.tasks),
            group.listId === undefined,
          ),
        ),
        false,
      );
    }
    case 'list': {
      const nodes = selectListTree(tasks, view.listId);
      const open = nodes.filter((node) => node.task.status !== 'completed');
      const done = nodes.filter((node) => node.task.status === 'completed');
      return finish(
        [
          treeSection('active', { type: 'none' }, open, false),
          treeSection('completed', { type: 'completed' }, done, true),
        ],
        sort === 'manual',
      );
    }
  }
}

/** Siblings of `row` in its section, in displayed order (the input of the move rules). */
export function siblingTasks(section: SectionModel, row: RowModel): TaskRecord[] {
  return section.rows
    .filter((other) => other.treeParent === row.treeParent && other.depth === row.depth)
    .map((other) => other.task);
}

/** Display text of a task: the title without the star prefix. */
export function displayTitle(task: TaskRecord): string {
  return decodeTitle(task.title).text;
}
