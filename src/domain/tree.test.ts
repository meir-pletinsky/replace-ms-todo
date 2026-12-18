import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildTaskTree,
  childrenOfTask,
  flattenTree,
  indexByKey,
  subtaskProgress,
} from '../domain/tree';
import { taskKey } from '../domain/types';
import { makeTask, pos, resetFactories } from '../test/factories';

beforeEach(resetFactories);

describe('buildTaskTree', () => {
  it('orders roots and children by native position (string compare)', () => {
    const parent = makeTask({ id: 'p', position: pos(5) });
    const first = makeTask({ id: 'a', position: pos(1) });
    const c2 = makeTask({ id: 'c2', parent: 'p', position: pos(20) });
    const c1 = makeTask({ id: 'c1', parent: 'p', position: pos(9) });
    const tree = buildTaskTree([parent, c2, first, c1]);
    expect(tree.map((n) => n.task.id)).toEqual(['a', 'p']);
    expect(tree[1]?.children.map((n) => n.task.id)).toEqual(['c1', 'c2']);
    expect(tree[1]?.children[0]?.depth).toBe(1);
  });

  it('shows orphans at the top level instead of dropping them', () => {
    const orphan = makeTask({ id: 'o', parent: 'missing' });
    expect(buildTaskTree([orphan]).map((n) => n.task.id)).toEqual(['o']);
  });

  it('renders deeper nesting without failing', () => {
    const a = makeTask({ id: 'a' });
    const b = makeTask({ id: 'b', parent: 'a' });
    const c = makeTask({ id: 'c', parent: 'b' });
    const flat = flattenTree(buildTaskTree([c, b, a]));
    expect(flat.map((n) => [n.task.id, n.depth])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
  });

  it('survives parent cycles and self-parenting', () => {
    const a = makeTask({ id: 'a', parent: 'b', position: pos(1) });
    const b = makeTask({ id: 'b', parent: 'a', position: pos(2) });
    const self = makeTask({ id: 's', parent: 's', position: pos(3) });
    const ids = flattenTree(buildTaskTree([a, b, self])).map((n) => n.task.id);
    expect(ids.sort()).toEqual(['a', 'b', 's']);
  });

  it('handles an empty list', () => {
    expect(buildTaskTree([])).toEqual([]);
  });
});

describe('subtask helpers', () => {
  it('computes done/total per parent', () => {
    const p = makeTask({ id: 'p' });
    const tasks = [
      p,
      makeTask({ parent: 'p', status: 'completed' }),
      makeTask({ parent: 'p' }),
      makeTask({ parent: 'p' }),
      makeTask({ id: 'other' }),
    ];
    const progress = subtaskProgress(tasks);
    expect(progress.get(taskKey('L1', 'p'))).toEqual({ done: 1, total: 3 });
    expect(progress.get(taskKey('L1', 'other'))).toBeUndefined();
  });

  it('indexes by (listId, id) so equal ids in different lists do not collide', () => {
    const a = makeTask({ id: 'same', listId: 'A' });
    const b = makeTask({ id: 'same', listId: 'B' });
    const index = indexByKey([a, b]);
    expect(index.get(taskKey('A', 'same'))).toBe(a);
    expect(index.get(taskKey('B', 'same'))).toBe(b);
  });

  it('finds the children of a task in native order', () => {
    const p = makeTask({ id: 'p' });
    const late = makeTask({ id: 'late', parent: 'p', position: pos(9) });
    const early = makeTask({ id: 'early', parent: 'p', position: pos(2) });
    const elsewhere = makeTask({ id: 'x', parent: 'p', listId: 'L2' });
    expect(childrenOfTask([p, late, early, elsewhere], p).map((t) => t.id)).toEqual([
      'early',
      'late',
    ]);
  });
});
