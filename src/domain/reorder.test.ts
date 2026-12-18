import { describe, expect, it } from 'vitest';
import { makeTask } from '../test/factories';
import { reorderTarget } from './reorder';

const a = makeTask({ id: 'a', position: '1' });
const b = makeTask({ id: 'b', position: '2' });
const c = makeTask({ id: 'c', position: '3' });
const siblings = [a, b, c];

describe('reorderTarget', () => {
  it('puts a task first when dropped before the first sibling', () => {
    expect(reorderTarget(siblings, 'c', 'a', 'before')).toEqual({});
  });

  it('places a task after the sibling it is dropped after', () => {
    expect(reorderTarget(siblings, 'a', 'b', 'after')).toEqual({ previous: 'b' });
    expect(reorderTarget(siblings, 'a', 'c', 'after')).toEqual({ previous: 'c' });
  });

  it('places a task before a middle sibling using the sibling above it', () => {
    expect(reorderTarget(siblings, 'c', 'b', 'before')).toEqual({ previous: 'a' });
  });

  it('ignores drops that would not change the order', () => {
    expect(reorderTarget(siblings, 'b', 'b', 'before')).toBeNull();
    expect(reorderTarget(siblings, 'b', 'a', 'after')).toBeNull();
    expect(reorderTarget(siblings, 'b', 'c', 'before')).toBeNull();
    expect(reorderTarget(siblings, 'a', 'b', 'before')).toBeNull();
  });

  it('ignores unknown tasks', () => {
    expect(reorderTarget(siblings, 'zzz', 'a', 'before')).toBeNull();
    expect(reorderTarget(siblings, 'a', 'zzz', 'before')).toBeNull();
  });

  it('keeps the parent of subtasks', () => {
    const s1 = makeTask({ id: 's1', parent: 'p', position: '1' });
    const s2 = makeTask({ id: 's2', parent: 'p', position: '2' });
    expect(reorderTarget([s1, s2], 's1', 's2', 'after')).toEqual({ parent: 'p', previous: 's2' });
    expect(reorderTarget([s1, s2], 's2', 's1', 'before')).toEqual({ parent: 'p' });
  });

  it('refuses to place anything after a hidden task', () => {
    const hidden = makeTask({ id: 'h', position: '2', hidden: true, status: 'completed' });
    expect(reorderTarget([a, hidden, c], 'c', 'h', 'after')).toBeNull();
    expect(reorderTarget([a, hidden, c], 'a', 'h', 'after')).toBeNull();
  });

  it('lets a hidden task move only to the first position', () => {
    const hidden = makeTask({ id: 'h', position: '3', hidden: true, status: 'completed' });
    expect(reorderTarget([a, b, hidden], 'h', 'a', 'before')).toEqual({});
    expect(reorderTarget([a, b, hidden], 'h', 'a', 'after')).toBeNull();
    expect(reorderTarget([a, b, hidden], 'h', 'b', 'before')).toBeNull();
  });
});
