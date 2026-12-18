import { beforeEach, describe, expect, it } from 'vitest';
import {
  incompleteTasks,
  listCounts,
  parentTitleOf,
  searchTasks,
  selectAll,
  selectCompleted,
  selectImportant,
  selectListTree,
  selectPlanned,
  sortTasks,
} from '../domain/selectors';
import { indexByKey } from '../domain/tree';
import { makeList, makeTask, pos, resetFactories } from '../test/factories';

beforeEach(resetFactories);

describe('Important view (test 17)', () => {
  it('collects incomplete star-prefixed tasks across lists only', () => {
    const tasks = [
      makeTask({ title: '⭐ One', listId: 'A' }),
      makeTask({ title: '⭐ Two', listId: 'B' }),
      makeTask({ title: '⭐ Done', listId: 'B', status: 'completed' }),
      makeTask({ title: '⭐ Gone', deleted: true }),
      makeTask({ title: '⭐' }),
      makeTask({ title: '\u2B50\uFE0F Emoji' }),
      makeTask({ title: 'Plain' }),
    ];
    expect(selectImportant(tasks).map((t) => t.title)).toEqual(['⭐ One', '⭐ Two']);
    expect(incompleteTasks(tasks)).toHaveLength(5);
  });
});

describe('Planned view (test 29)', () => {
  it('groups overdue / today / upcoming by lexical date comparison', () => {
    const tasks = [
      makeTask({ id: 'up', due: '2026-12-19T00:00:00.000Z' }),
      makeTask({ id: 'now2', due: '2026-12-18T00:00:00.000Z' }),
      makeTask({ id: 'late', due: '2026-12-01T00:00:00.000Z' }),
      makeTask({ id: 'late0', due: '2026-11-30T00:00:00.000Z' }),
      makeTask({ id: 'none' }),
      makeTask({ id: 'done', due: '2026-12-18T00:00:00.000Z', status: 'completed' }),
      makeTask({ id: 'bad', due: 'garbage' }),
    ];
    const groups = selectPlanned(tasks, '2026-12-18');
    expect(groups.overdue.map((t) => t.id)).toEqual(['late0', 'late']);
    expect(groups.today.map((t) => t.id)).toEqual(['now2']);
    expect(groups.upcoming.map((t) => t.id)).toEqual(['up']);
  });
});

describe('All view', () => {
  const lists = [makeList({ id: 'A', title: 'A' }), makeList({ id: 'B', title: 'B' })];

  it('groups by list in list order with subtasks following their parent', () => {
    const parent = makeTask({ id: 'p', listId: 'B', position: pos(1) });
    const tasks = [
      makeTask({ id: 'a1', listId: 'A', position: pos(2) }),
      makeTask({ id: 'child', listId: 'B', parent: 'p', position: pos(1) }),
      parent,
      makeTask({ id: 'done', listId: 'A', status: 'completed' }),
    ];
    const groups = selectAll(tasks, lists, 'list');
    expect(groups.map((g) => g.key)).toEqual(['A', 'B']);
    expect(groups[1]?.tasks.map((t) => t.id)).toEqual(['p', 'child']);
  });

  it('skips empty lists and groups by date with an undated bucket last', () => {
    const tasks = [
      makeTask({ id: 'x', due: '2026-12-20T00:00:00.000Z' }),
      makeTask({ id: 'y', due: '2026-12-19T00:00:00.000Z' }),
      makeTask({ id: 'z' }),
    ];
    expect(selectAll(tasks, lists, 'list')).toEqual([]);
    const groups = selectAll(
      tasks.map((t) => ({ ...t, listId: 'A' })),
      lists,
      'date',
    );
    expect(groups.map((g) => g.key)).toEqual(['2026-12-19', '2026-12-20', 'no-date']);
    expect(groups[2]?.date).toBeNull();
  });
});

describe('Completed view (test 17, 19)', () => {
  it('includes hidden completed tasks from all lists, newest first', () => {
    const tasks = [
      makeTask({
        id: 'old',
        status: 'completed',
        hidden: true,
        completed: '2026-01-01T10:00:00.000Z',
      }),
      makeTask({
        id: 'new',
        status: 'completed',
        listId: 'B',
        completed: '2026-06-01T10:00:00.000Z',
      }),
      makeTask({ id: 'open' }),
      makeTask({ id: 'gone', status: 'completed', deleted: true }),
    ];
    expect(selectCompleted(tasks).map((t) => t.id)).toEqual(['new', 'old']);
  });
});

describe('Search (test 18)', () => {
  const tasks = [
    makeTask({ id: '1', title: '⭐ Buy Milk' }),
    makeTask({ id: '2', title: 'שלום עולם', notes: 'note about ПРИВЕТ' }),
    makeTask({ id: '3', title: 'Done thing', status: 'completed', notes: 'milk too' }),
    makeTask({ id: '4', title: 'ΣΊΣΥΦΟΣ' }),
    makeTask({ id: '5', title: 'Cafe\u0301 au lait' }),
    makeTask({ id: '6', title: 'milk gone', deleted: true }),
  ];

  it('matches decoded title and notes case-insensitively', () => {
    expect(searchTasks(tasks, 'MILK').map((t) => t.id)).toEqual(['1']);
    expect(searchTasks(tasks, 'привет').map((t) => t.id)).toEqual(['2']);
    expect(searchTasks(tasks, 'שלום').map((t) => t.id)).toEqual(['2']);
  });

  it('does not match the star prefix itself as title text', () => {
    expect(searchTasks(tasks, '⭐')).toEqual([]);
  });

  it('can include completed tasks and ignores deleted ones', () => {
    expect(searchTasks(tasks, 'milk', { includeCompleted: true }).map((t) => t.id)).toEqual([
      '1',
      '3',
    ]);
  });

  it('handles Unicode normalisation and locale-specific case folding', () => {
    expect(searchTasks(tasks, 'Café'.normalize('NFC')).map((t) => t.id)).toEqual(['5']);
    expect(searchTasks(tasks, 'σίσυφος', { locale: 'el' }).map((t) => t.id)).toEqual(['4']);
  });

  it('returns nothing for a blank query', () => {
    expect(searchTasks(tasks, '   ')).toEqual([]);
  });
});

describe('List view and breadcrumbs', () => {
  it('builds the tree of one list only', () => {
    const tasks = [
      makeTask({ id: 'a', listId: 'A' }),
      makeTask({ id: 'b', listId: 'B' }),
      makeTask({ id: 'gone', listId: 'A', deleted: true }),
    ];
    expect(selectListTree(tasks, 'A').map((n) => n.task.id)).toEqual(['a']);
  });

  it('resolves the decoded parent title for flat subtask rows', () => {
    const parent = makeTask({ id: 'p', title: '⭐ Parent' });
    const child = makeTask({ id: 'c', parent: 'p' });
    const orphan = makeTask({ id: 'o', parent: 'zzz' });
    const index = indexByKey([parent, child, orphan]);
    expect(parentTitleOf(child, index)).toBe('Parent');
    expect(parentTitleOf(orphan, index)).toBeUndefined();
    expect(parentTitleOf(parent, index)).toBeUndefined();
  });

  it('derives list counts and keeps completed separate from incomplete', () => {
    const tasks = [
      makeTask({ listId: 'A' }),
      makeTask({ listId: 'A', status: 'completed' }),
      makeTask({ listId: 'A', deleted: true }),
      makeTask({ listId: 'B' }),
    ];
    expect(listCounts(tasks, 'A')).toEqual({ incomplete: 1, completed: 1 });
  });
});

describe('sortTasks (view only)', () => {
  const tasks = [
    makeTask({ id: 'b', title: 'banana', due: '2026-12-20T00:00:00.000Z' }),
    makeTask({ id: 'a', title: '⭐ Apple' }),
    makeTask({ id: 'c', title: 'cherry', status: 'completed', due: '2026-12-19T00:00:00.000Z' }),
    makeTask({ id: 'd', title: 'date' }),
  ];

  it('keeps native order for manual', () => {
    expect(sortTasks(tasks, 'manual').map((t) => t.id)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('sorts by decoded title', () => {
    expect(sortTasks(tasks, 'title', 'en').map((t) => t.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('sorts by due date with undated last', () => {
    expect(sortTasks(tasks, 'due').map((t) => t.id)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('sorts incomplete before completed', () => {
    expect(sortTasks(tasks, 'completion').map((t) => t.id)).toEqual(['b', 'a', 'd', 'c']);
  });

  it('sorts important first', () => {
    expect(sortTasks(tasks, 'importance').map((t) => t.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never mutates its input', () => {
    const before = tasks.map((t) => t.id);
    sortTasks(tasks, 'title');
    expect(tasks.map((t) => t.id)).toEqual(before);
  });
});
