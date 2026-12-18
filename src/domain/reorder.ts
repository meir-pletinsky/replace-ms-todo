import type { MoveTarget } from './moveRules';
import { isHidden } from './moveRules';
import type { TaskRecord } from './types';

export type DropPlacement = 'before' | 'after';

/**
 * Where a dragged task goes when it is dropped before or after another sibling, expressed as the
 * `tasks.move` target (spec §6). Returns `null` for drops that change nothing or that the API
 * would refuse, so the UI can ignore them instead of failing: hidden tasks only move to the first
 * position and nothing can be placed directly after a hidden task.
 *
 * `siblings` are the tasks at one level, in displayed (native) order, including the dragged one.
 */
export function reorderTarget(
  siblings: readonly TaskRecord[],
  draggedId: string,
  overId: string,
  placement: DropPlacement,
): MoveTarget | null {
  if (draggedId === overId) return null;
  const originalIndex = siblings.findIndex((task) => task.id === draggedId);
  const dragged = siblings[originalIndex];
  if (!dragged) return null;
  const others = siblings.filter((task) => task.id !== draggedId);
  const overIndex = others.findIndex((task) => task.id === overId);
  if (overIndex < 0) return null;

  const insertAt = placement === 'before' ? overIndex : overIndex + 1;
  if (insertAt === originalIndex) return null;
  const previous = others[insertAt - 1];
  if (isHidden(dragged) && previous) return null;
  if (previous && isHidden(previous)) return null;

  return {
    ...(dragged.parent ? { parent: dragged.parent } : {}),
    ...(previous ? { previous: previous.id } : {}),
  };
}
