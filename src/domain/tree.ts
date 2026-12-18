import { compareByPosition } from './position';
import { taskKey, type TaskRecord } from './types';

export interface TaskNode {
  task: TaskRecord;
  children: TaskNode[];
  depth: number;
}

/**
 * Builds the nested view of one list: top-level tasks in native position order with subtasks in
 * native sibling order. Tasks whose parent is missing (or that form a cycle) are shown at the top
 * level instead of being dropped, and data nested deeper than one level is rendered, not rejected.
 */
export function buildTaskTree(tasks: readonly TaskRecord[]): TaskNode[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const childrenOf = new Map<string, TaskRecord[]>();
  const roots: TaskRecord[] = [];
  for (const task of tasks) {
    const parent = task.parent ? byId.get(task.parent) : undefined;
    if (parent && parent.id !== task.id) {
      const siblings = childrenOf.get(parent.id);
      if (siblings) siblings.push(task);
      else childrenOf.set(parent.id, [task]);
    } else {
      roots.push(task);
    }
  }

  const visited = new Set<string>();
  const build = (task: TaskRecord, depth: number): TaskNode => {
    visited.add(task.id);
    const children = (childrenOf.get(task.id) ?? [])
      .slice()
      .sort(compareByPosition)
      .filter((child) => !visited.has(child.id))
      .map((child) => build(child, depth + 1));
    return { task, children, depth };
  };

  const nodes = roots
    .slice()
    .sort(compareByPosition)
    .map((root) => build(root, 0));

  // Anything unreachable from a root is part of a parent cycle: surface it at the top level.
  const cyclic = tasks.filter((task) => !visited.has(task.id)).sort(compareByPosition);
  for (const task of cyclic) {
    if (!visited.has(task.id)) nodes.push(build(task, 0));
  }
  return nodes;
}

export function flattenTree(nodes: readonly TaskNode[]): TaskNode[] {
  const out: TaskNode[] = [];
  const walk = (list: readonly TaskNode[]) => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export interface SubtaskProgress {
  done: number;
  total: number;
}

/** `done/total` subtask counts per parent, keyed by `(listId, parentId)`. */
export function subtaskProgress(tasks: readonly TaskRecord[]): Map<string, SubtaskProgress> {
  const progress = new Map<string, SubtaskProgress>();
  for (const task of tasks) {
    if (!task.parent) continue;
    const key = taskKey(task.listId, task.parent);
    const entry = progress.get(key) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (task.status === 'completed') entry.done += 1;
    progress.set(key, entry);
  }
  return progress;
}

export function indexByKey(tasks: readonly TaskRecord[]): Map<string, TaskRecord> {
  return new Map(tasks.map((task) => [taskKey(task.listId, task.id), task]));
}

export function childrenOfTask(tasks: readonly TaskRecord[], parent: TaskRecord): TaskRecord[] {
  return tasks
    .filter((task) => task.listId === parent.listId && task.parent === parent.id)
    .sort(compareByPosition);
}
