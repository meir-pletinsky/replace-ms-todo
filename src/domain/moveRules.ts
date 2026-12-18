import { compareByPosition } from './position';
import { MAX_SUBTASKS_PER_TASK, type TaskRecord } from './types';

export type MoveBlockReason =
  | 'first'
  | 'last'
  | 'hidden'
  | 'completed_hidden'
  | 'assigned'
  | 'repeating'
  | 'target_hidden'
  | 'has_subtasks'
  | 'parent_is_subtask'
  | 'subtask_limit'
  | 'no_parent'
  | 'no_previous_sibling';

export interface MoveTarget {
  parent?: string;
  previous?: string;
}

export interface MoveAction {
  allowed: boolean;
  reason?: MoveBlockReason;
  target?: MoveTarget;
}

export interface MoveActions {
  moveUp: MoveAction;
  moveDown: MoveAction;
  makeSubtask: MoveAction;
  removeFromParent: MoveAction;
  moveToList: MoveAction;
}

export const isAssigned = (task: TaskRecord): boolean => task.assignmentInfo != null;
export const isRepeating = (task: TaskRecord): boolean => task.recurrence != null;
export const isHidden = (task: TaskRecord): boolean => task.hidden === true;
export const isCompletedHidden = (task: TaskRecord): boolean =>
  task.status === 'completed' && isHidden(task);

const blocked = (reason: MoveBlockReason): MoveAction => ({ allowed: false, reason });
const allowed = (target?: MoveTarget): MoveAction =>
  target ? { allowed: true, target } : { allowed: true };

/**
 * Hidden and completed-hidden tasks can only be moved to the first position (spec §6); anything
 * else is disabled up front instead of failing at the API.
 */
function reorderRestriction(task: TaskRecord, toFirst: boolean): MoveBlockReason | null {
  if (isCompletedHidden(task) && !toFirst) return 'completed_hidden';
  if (isHidden(task) && !toFirst) return 'hidden';
  return null;
}

/**
 * Which move actions are available for `task`.
 *
 * @param siblings visible siblings at the same level, in native order (includes `task`)
 * @param listTasks every task of the same list (used for subtask counts and nesting targets)
 */
export function getMoveActions(
  task: TaskRecord,
  siblings: readonly TaskRecord[],
  listTasks: readonly TaskRecord[],
): MoveActions {
  const index = siblings.findIndex((sibling) => sibling.id === task.id);
  const parent: { parent?: string } = task.parent ? { parent: task.parent } : {};

  let moveUp: MoveAction;
  if (index <= 0) {
    moveUp = blocked('first');
  } else {
    const toFirst = index === 1;
    const restriction = reorderRestriction(task, toFirst);
    const previous = siblings[index - 2];
    if (restriction) moveUp = blocked(restriction);
    else if (previous && isHidden(previous)) moveUp = blocked('target_hidden');
    else moveUp = allowed({ ...parent, ...(previous ? { previous: previous.id } : {}) });
  }

  let moveDown: MoveAction;
  if (index < 0 || index >= siblings.length - 1) {
    moveDown = blocked('last');
  } else {
    const restriction = reorderRestriction(task, false);
    const previous = siblings[index + 1];
    if (restriction) moveDown = blocked(restriction);
    else if (previous && isHidden(previous)) moveDown = blocked('target_hidden');
    else moveDown = allowed({ ...parent, ...(previous ? { previous: previous.id } : {}) });
  }

  return {
    moveUp,
    moveDown,
    makeSubtask: checkMakeSubtask(task, siblings, index, listTasks),
    removeFromParent: checkRemoveFromParent(task),
    moveToList: checkMoveToList(task),
  };
}

function checkMakeSubtask(
  task: TaskRecord,
  siblings: readonly TaskRecord[],
  index: number,
  listTasks: readonly TaskRecord[],
): MoveAction {
  if (task.parent) return blocked('parent_is_subtask');
  if (isAssigned(task)) return blocked('assigned');
  if (isRepeating(task)) return blocked('repeating');
  if (isCompletedHidden(task)) return blocked('completed_hidden');
  if (isHidden(task)) return blocked('hidden');
  if (listTasks.some((other) => other.parent === task.id)) return blocked('has_subtasks');
  const newParent = index > 0 ? siblings[index - 1] : undefined;
  if (!newParent) return blocked('no_previous_sibling');
  if (newParent.parent) return blocked('parent_is_subtask');
  if (isAssigned(newParent)) return blocked('assigned');
  if (isRepeating(newParent)) return blocked('repeating');
  if (isHidden(newParent)) return blocked('target_hidden');
  const children = listTasks
    .filter((other) => other.parent === newParent.id)
    .sort(compareByPosition);
  if (children.length >= MAX_SUBTASKS_PER_TASK) return blocked('subtask_limit');
  const lastVisible = [...children].reverse().find((child) => !isHidden(child));
  return allowed({ parent: newParent.id, ...(lastVisible ? { previous: lastVisible.id } : {}) });
}

function checkRemoveFromParent(task: TaskRecord): MoveAction {
  if (!task.parent) return blocked('no_parent');
  if (isCompletedHidden(task)) return blocked('completed_hidden');
  if (isHidden(task)) return blocked('hidden');
  if (isAssigned(task)) return blocked('assigned');
  if (isRepeating(task)) return blocked('repeating');
  return allowed({ previous: task.parent });
}

function checkMoveToList(task: TaskRecord): MoveAction {
  if (isRepeating(task)) return blocked('repeating');
  if (isAssigned(task)) return blocked('assigned');
  if (isCompletedHidden(task)) return blocked('completed_hidden');
  if (isHidden(task)) return blocked('hidden');
  return allowed();
}
