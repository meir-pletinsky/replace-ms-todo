import { beforeEach, describe, expect, it } from 'vitest';
import { getMoveActions } from '../domain/moveRules';
import { MAX_SUBTASKS_PER_TASK } from '../domain/types';
import { makeTask, pos, resetFactories } from '../test/factories';

beforeEach(resetFactories);

function setup() {
  const a = makeTask({ id: 'a', position: pos(1) });
  const b = makeTask({ id: 'b', position: pos(2) });
  const c = makeTask({ id: 'c', position: pos(3) });
  return { a, b, c, all: [a, b, c] };
}

describe('reorder targets', () => {
  it('computes previous/parent for move up and down', () => {
    const { a, b, c, all } = setup();
    expect(getMoveActions(a, all, all).moveUp).toEqual({ allowed: false, reason: 'first' });
    expect(getMoveActions(b, all, all).moveUp).toEqual({ allowed: true, target: {} });
    expect(getMoveActions(c, all, all).moveUp.target).toEqual({ previous: 'a' });
    expect(getMoveActions(a, all, all).moveDown.target).toEqual({ previous: 'b' });
    expect(getMoveActions(b, all, all).moveDown.target).toEqual({ previous: 'c' });
    expect(getMoveActions(c, all, all).moveDown).toEqual({ allowed: false, reason: 'last' });
  });

  it('keeps the parent when reordering subtasks', () => {
    const p = makeTask({ id: 'p' });
    const s1 = makeTask({ id: 's1', parent: 'p', position: pos(1) });
    const s2 = makeTask({ id: 's2', parent: 'p', position: pos(2) });
    const s3 = makeTask({ id: 's3', parent: 'p', position: pos(3) });
    const siblings = [s1, s2, s3];
    expect(getMoveActions(s3, siblings, [p, ...siblings]).moveUp.target).toEqual({
      parent: 'p',
      previous: 's1',
    });
    expect(getMoveActions(s2, siblings, [p, ...siblings]).moveUp.target).toEqual({ parent: 'p' });
  });

  it('reports an unknown task as unmovable', () => {
    const { a, b } = setup();
    const ghost = makeTask({ id: 'ghost' });
    const actions = getMoveActions(ghost, [a, b], [a, b]);
    expect(actions.moveUp.allowed).toBe(false);
    expect(actions.moveDown.allowed).toBe(false);
  });
});

describe('restrictions are pre-empted by disabling (test 34)', () => {
  it('completed-hidden tasks can only move to the first position', () => {
    const a = makeTask({ id: 'a' });
    const b = makeTask({ id: 'b' });
    const h = makeTask({ id: 'h', status: 'completed', hidden: true });
    const siblings = [a, b, h];
    const actions = getMoveActions(h, siblings, siblings);
    expect(actions.moveUp).toEqual({ allowed: false, reason: 'completed_hidden' });
    expect(actions.moveDown.allowed).toBe(false);
    expect(actions.makeSubtask).toEqual({ allowed: false, reason: 'completed_hidden' });
    expect(actions.moveToList).toEqual({ allowed: false, reason: 'completed_hidden' });
    const second = getMoveActions(h, [a, h], [a, h]);
    expect(second.moveUp).toEqual({ allowed: true, target: {} });
  });

  it('hidden tasks cannot be nested, moved down or moved to another list', () => {
    const a = makeTask({ id: 'a' });
    const h = makeTask({ id: 'h', hidden: true });
    const z = makeTask({ id: 'z' });
    const actions = getMoveActions(h, [a, h, z], [a, h, z]);
    expect(actions.makeSubtask).toEqual({ allowed: false, reason: 'hidden' });
    expect(actions.moveDown).toEqual({ allowed: false, reason: 'hidden' });
    expect(actions.moveToList).toEqual({ allowed: false, reason: 'hidden' });
    expect(actions.moveUp.allowed).toBe(true);
  });

  it('a hidden task cannot be the previous sibling target', () => {
    const a = makeTask({ id: 'a' });
    const hidden = makeTask({ id: 'hidden', hidden: true });
    const c = makeTask({ id: 'c' });
    const d = makeTask({ id: 'd' });
    expect(getMoveActions(d, [hidden, c, d], [hidden, c, d]).moveUp).toEqual({
      allowed: false,
      reason: 'target_hidden',
    });
    expect(getMoveActions(a, [a, hidden], [a, hidden]).moveDown).toEqual({
      allowed: false,
      reason: 'target_hidden',
    });
  });

  it('assigned and repeating tasks cannot become subtasks, parents or change list', () => {
    const a = makeTask({ id: 'a' });
    const assigned = makeTask({ id: 'as', assignmentInfo: { surfaceType: 'DOCUMENT' } });
    const repeating = makeTask({ id: 'rp', recurrence: { rule: 'daily' } });
    const after = makeTask({ id: 'after' });
    const list = [a, assigned, repeating, after];
    expect(getMoveActions(assigned, list, list).makeSubtask).toEqual({
      allowed: false,
      reason: 'assigned',
    });
    expect(getMoveActions(assigned, list, list).moveToList).toEqual({
      allowed: false,
      reason: 'assigned',
    });
    expect(getMoveActions(repeating, list, list).makeSubtask).toEqual({
      allowed: false,
      reason: 'repeating',
    });
    expect(getMoveActions(repeating, list, list).moveToList).toEqual({
      allowed: false,
      reason: 'repeating',
    });
    expect(getMoveActions(repeating, list, list).moveUp.allowed).toBe(true);
    // a task right after an assigned / repeating task cannot be nested under it
    expect(getMoveActions(repeating, list, list).makeSubtask.allowed).toBe(false);
    expect(getMoveActions(after, list, list).makeSubtask).toEqual({
      allowed: false,
      reason: 'repeating',
    });
    const behindAssigned = [a, assigned, after];
    expect(getMoveActions(after, behindAssigned, behindAssigned).makeSubtask).toEqual({
      allowed: false,
      reason: 'assigned',
    });
    const behindHidden = [a, makeTask({ id: 'hh', hidden: true }), after];
    expect(getMoveActions(after, behindHidden, behindHidden).makeSubtask).toEqual({
      allowed: false,
      reason: 'target_hidden',
    });
  });

  it('assigned and repeating subtasks cannot leave their parent', () => {
    const p = makeTask({ id: 'p' });
    const s = makeTask({ id: 's', parent: 'p', assignmentInfo: {} });
    const r = makeTask({ id: 'r', parent: 'p', recurrence: {} });
    const h = makeTask({ id: 'hs', parent: 'p', hidden: true });
    const ch = makeTask({ id: 'chs', parent: 'p', hidden: true, status: 'completed' });
    const all = [p, s, r, h, ch];
    expect(getMoveActions(s, [s], all).removeFromParent).toEqual({
      allowed: false,
      reason: 'assigned',
    });
    expect(getMoveActions(r, [r], all).removeFromParent).toEqual({
      allowed: false,
      reason: 'repeating',
    });
    expect(getMoveActions(h, [h], all).removeFromParent).toEqual({
      allowed: false,
      reason: 'hidden',
    });
    expect(getMoveActions(ch, [ch], all).removeFromParent).toEqual({
      allowed: false,
      reason: 'completed_hidden',
    });
  });
});

describe('nesting', () => {
  it('nests under the previous sibling after its last visible child', () => {
    const a = makeTask({ id: 'a', position: pos(1) });
    const k1 = makeTask({ id: 'k1', parent: 'a', position: pos(1) });
    const k2 = makeTask({ id: 'k2', parent: 'a', position: pos(2) });
    const khidden = makeTask({
      id: 'kh',
      parent: 'a',
      position: pos(3),
      hidden: true,
      status: 'completed',
    });
    const b = makeTask({ id: 'b', position: pos(2) });
    const all = [a, k1, k2, khidden, b];
    expect(getMoveActions(b, [a, b], all).makeSubtask).toEqual({
      allowed: true,
      target: { parent: 'a', previous: 'k2' },
    });
  });

  it('nests as the first child when the previous sibling has none', () => {
    const a = makeTask({ id: 'a' });
    const b = makeTask({ id: 'b' });
    expect(getMoveActions(b, [a, b], [a, b]).makeSubtask).toEqual({
      allowed: true,
      target: { parent: 'a' },
    });
  });

  it('disables nesting for the first task, subtasks and tasks that have subtasks', () => {
    const a = makeTask({ id: 'a' });
    const b = makeTask({ id: 'b' });
    const kid = makeTask({ id: 'kid', parent: 'b' });
    const all = [a, b, kid];
    expect(getMoveActions(a, [a, b], all).makeSubtask).toEqual({
      allowed: false,
      reason: 'no_previous_sibling',
    });
    expect(getMoveActions(b, [a, b], all).makeSubtask).toEqual({
      allowed: false,
      reason: 'has_subtasks',
    });
    expect(getMoveActions(kid, [kid], all).makeSubtask).toEqual({
      allowed: false,
      reason: 'parent_is_subtask',
    });
  });

  it('refuses a previous sibling that is itself a subtask', () => {
    const sub1 = makeTask({ id: 'sub1', parent: 'zz' });
    const sub2 = makeTask({ id: 'sub2' });
    expect(getMoveActions(sub2, [sub1, sub2], [sub1, sub2]).makeSubtask).toEqual({
      allowed: false,
      reason: 'parent_is_subtask',
    });
  });

  it('respects the 2,000 subtasks per task limit', () => {
    const a = makeTask({ id: 'a' });
    const b = makeTask({ id: 'b' });
    const kids = Array.from({ length: MAX_SUBTASKS_PER_TASK }, (_, i) =>
      makeTask({ id: `k${i}`, parent: 'a', position: pos(i) }),
    );
    expect(getMoveActions(b, [a, b], [a, b, ...kids]).makeSubtask).toEqual({
      allowed: false,
      reason: 'subtask_limit',
    });
  });

  it('removes a subtask from its parent by placing it right after the parent', () => {
    const p = makeTask({ id: 'p' });
    const s = makeTask({ id: 's', parent: 'p' });
    expect(getMoveActions(s, [s], [p, s]).removeFromParent).toEqual({
      allowed: true,
      target: { previous: 'p' },
    });
    expect(getMoveActions(p, [p], [p, s]).removeFromParent).toEqual({
      allowed: false,
      reason: 'no_parent',
    });
  });

  it('allows moving an ordinary task to another list', () => {
    const a = makeTask({ id: 'a' });
    expect(getMoveActions(a, [a], [a]).moveToList).toEqual({ allowed: true });
  });
});
