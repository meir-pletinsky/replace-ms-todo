import { describe, expect, it } from 'vitest';
import { STAR } from '../domain/title';
import type { ListView } from '../domain/types';
import { makeTask, pos } from '../test/factories';
import {
  buildViewModel,
  displayTitle,
  isSearching,
  siblingTasks,
  type ViewInput,
  type ViewModel,
} from './viewModel';

const lists: ListView[] = [
  { id: 'A', title: 'Alpha', imported: false },
  { id: 'B', title: 'Beta', imported: false },
];

const task = (id: string, listId: string, position: number, extra = {}) =>
  makeTask({ id, listId, title: id, position: pos(position), ...extra });

const base = (overrides: Partial<ViewInput> = {}): ViewInput => ({
  view: { kind: 'all' },
  sort: 'manual',
  grouping: 'list',
  query: '',
  includeCompleted: false,
  tasks: [],
  lists,
  today: '2026-06-15',
  locale: 'en',
  ...overrides,
});

const ids = (model: ViewModel, section = 0) =>
  model.sections[section]?.rows.map((row) => row.task.id) ?? [];

describe('List view', () => {
  const tasks = [
    task('a1', 'A', 1),
    task('a1s1', 'A', 1, { parent: 'a1' }),
    task('a1s2', 'A', 2, { parent: 'a1', status: 'completed' }),
    task('a2', 'A', 2),
    task('a3', 'A', 3, { status: 'completed', completed: '2026-06-01T00:00:00.000Z' }),
    task('b1', 'B', 1),
  ];

  it('nests subtasks under their parent and moves completed tasks into a collapsible section', () => {
    const model = buildViewModel(base({ view: { kind: 'list', listId: 'A' }, tasks }));
    expect(model.sections.map((s) => s.key)).toEqual(['active', 'completed']);
    expect(ids(model, 0)).toEqual(['a1', 'a1s1', 'a1s2', 'a2']);
    expect(model.sections[0]?.rows.map((r) => r.depth)).toEqual([0, 1, 1, 0]);
    expect(model.sections[0]?.collapsible).toBe(false);
    expect(model.sections[1]).toMatchObject({ collapsible: true, count: 1 });
    expect(ids(model, 1)).toEqual(['a3']);
    expect(model.reorderable).toBe(true);
  });

  it('reports subtask progress on the parent row', () => {
    const model = buildViewModel(base({ view: { kind: 'list', listId: 'A' }, tasks }));
    expect(model.sections[0]?.rows[0]?.progress).toEqual({ done: 1, total: 2 });
    expect(model.sections[0]?.rows[3]?.progress).toBeUndefined();
  });

  it('sorts only top-level tasks when a sort is chosen and disables reordering', () => {
    const model = buildViewModel(
      base({
        view: { kind: 'list', listId: 'A' },
        tasks: [task('b', 'A', 1), task('a', 'A', 2), task('a-sub', 'A', 1, { parent: 'a' })],
        sort: 'title',
      }),
    );
    expect(ids(model)).toEqual(['a', 'a-sub', 'b']);
    expect(model.reorderable).toBe(false);
  });

  it('is empty for a list without tasks', () => {
    const model = buildViewModel(base({ view: { kind: 'list', listId: 'A' } }));
    expect(model).toMatchObject({ sections: [], total: 0 });
  });

  it('computes siblings of a row at the same level in displayed order', () => {
    const model = buildViewModel(base({ view: { kind: 'list', listId: 'A' }, tasks }));
    const section = model.sections[0]!;
    const sub = section.rows.find((row) => row.task.id === 'a1s1')!;
    const top = section.rows.find((row) => row.task.id === 'a2')!;
    expect(siblingTasks(section, sub).map((t) => t.id)).toEqual(['a1s1', 'a1s2']);
    expect(siblingTasks(section, top).map((t) => t.id)).toEqual(['a1', 'a2']);
  });

  it('does not show deleted tasks', () => {
    const model = buildViewModel(
      base({
        view: { kind: 'list', listId: 'A' },
        tasks: [task('x', 'A', 1), task('gone', 'A', 2, { deleted: true })],
      }),
    );
    expect(ids(model)).toEqual(['x']);
  });
});

describe('Flat views', () => {
  it('Important lists starred open tasks of every list in list order with list names', () => {
    const tasks = [
      task('b1', 'B', 1, { title: `${STAR}b1` }),
      task('a1', 'A', 5, { title: `${STAR}a1` }),
      task('plain', 'A', 1),
      task('done', 'A', 2, { title: `${STAR}done`, status: 'completed' }),
    ];
    const model = buildViewModel(base({ view: { kind: 'important' }, tasks }));
    expect(ids(model)).toEqual(['a1', 'b1']);
    expect(model.sections[0]?.rows.map((r) => r.listTitle)).toEqual(['Alpha', 'Beta']);
    expect(model.reorderable).toBe(false);
  });

  it('shows a breadcrumb with the parent title for subtasks', () => {
    const tasks = [
      task('p', 'A', 1, { title: `${STAR}Parent`, due: '2026-06-15T00:00:00.000Z' }),
      task('s', 'A', 1, { parent: 'p', due: '2026-06-16T00:00:00.000Z' }),
    ];
    const model = buildViewModel(base({ view: { kind: 'planned' }, tasks }));
    const rows = model.sections.flatMap((section) => section.rows);
    expect(rows.find((r) => r.task.id === 's')).toMatchObject({ parentTitle: 'Parent', depth: 0 });
    expect(rows.find((r) => r.task.id === 'p')?.parentTitle).toBeUndefined();
  });

  it('Planned groups into overdue, today and upcoming and skips empty groups', () => {
    const tasks = [
      task('late', 'A', 1, { due: '2026-06-01T00:00:00.000Z' }),
      task('now', 'A', 2, { due: '2026-06-15T00:00:00.000Z' }),
      task('soon', 'B', 1, { due: '2026-07-01T00:00:00.000Z' }),
      task('later', 'B', 2, { due: '2026-08-01T00:00:00.000Z' }),
      task('nodue', 'B', 3),
      task('doneDue', 'B', 4, { due: '2026-06-02T00:00:00.000Z', status: 'completed' }),
    ];
    const model = buildViewModel(base({ view: { kind: 'planned' }, tasks }));
    expect(model.sections.map((s) => s.heading)).toEqual([
      { type: 'bucket', bucket: 'overdue' },
      { type: 'bucket', bucket: 'today' },
      { type: 'bucket', bucket: 'upcoming' },
    ]);
    expect(ids(model, 2)).toEqual(['soon', 'later']);

    const noOverdue = buildViewModel(
      base({ view: { kind: 'planned' }, tasks: tasks.filter((t) => t.id !== 'late') }),
    );
    expect(noOverdue.sections.map((s) => s.key)).toEqual(['today', 'upcoming']);
  });

  it('Planned applies the chosen sort inside each group', () => {
    const tasks = [
      task('z', 'A', 1, { due: '2026-07-01T00:00:00.000Z' }),
      task('b', 'A', 2, { due: '2026-07-02T00:00:00.000Z' }),
    ];
    const model = buildViewModel(base({ view: { kind: 'planned' }, tasks, sort: 'title' }));
    expect(ids(model)).toEqual(['b', 'z']);
  });

  it('Completed lists completed tasks (including hidden) most recent first', () => {
    const tasks = [
      task('old', 'A', 1, { status: 'completed', completed: '2026-01-01T00:00:00.000Z' }),
      task('new', 'B', 1, { status: 'completed', completed: '2026-03-01T00:00:00.000Z' }),
      task('hid', 'A', 2, {
        status: 'completed',
        hidden: true,
        completed: '2026-02-01T00:00:00.000Z',
      }),
      task('open', 'A', 3),
    ];
    const model = buildViewModel(base({ view: { kind: 'completed' }, tasks }));
    expect(ids(model)).toEqual(['new', 'hid', 'old']);
    expect(
      ids(buildViewModel(base({ view: { kind: 'completed' }, tasks, sort: 'completion' }))),
    ).toEqual(['new', 'hid', 'old']);
    expect(
      ids(buildViewModel(base({ view: { kind: 'completed' }, tasks, sort: 'title' }))),
    ).toEqual(['hid', 'new', 'old']);
  });

  it('All groups by list in list order or by due date', () => {
    const tasks = [
      task('b1', 'B', 1, { due: '2026-07-01T00:00:00.000Z' }),
      task('a1', 'A', 1),
      task('a2', 'A', 2, { due: '2026-06-20T00:00:00.000Z' }),
    ];
    const byList = buildViewModel(base({ tasks }));
    expect(byList.sections.map((s) => s.heading)).toEqual([
      { type: 'list', listId: 'A' },
      { type: 'list', listId: 'B' },
    ]);
    expect(byList.sections[0]?.rows[0]?.listTitle).toBeUndefined();

    const byDate = buildViewModel(base({ tasks, grouping: 'date' }));
    expect(byDate.sections.map((s) => s.heading)).toEqual([
      { type: 'date', ymd: '2026-06-20' },
      { type: 'date', ymd: '2026-07-01' },
      { type: 'date', ymd: null },
    ]);
    expect(byDate.sections[0]?.rows[0]?.listTitle).toBe('Alpha');
  });
});

describe('Search', () => {
  const tasks = [
    task('milk', 'A', 1, { title: 'Buy milk' }),
    task('moloko', 'B', 1, { title: 'Купить Молоко', notes: 'для кофе' }),
    task('notes', 'B', 2, { title: 'Other', notes: 'remember the MILK' }),
    task('done', 'A', 2, { title: 'milk done', status: 'completed' }),
  ];

  it('searches every list, ignores the current view and hides completed tasks by default', () => {
    const model = buildViewModel(
      base({ view: { kind: 'list', listId: 'A' }, tasks, query: ' milk ' }),
    );
    expect(model.searching).toBe(true);
    expect(model.reorderable).toBe(false);
    expect(ids(model)).toEqual(['milk', 'notes']);
    expect(model.sections[0]?.rows[0]?.listTitle).toBe('Alpha');
  });

  it('can include completed tasks and is locale aware', () => {
    expect(ids(buildViewModel(base({ tasks, query: 'milk', includeCompleted: true })))).toEqual([
      'milk',
      'done',
      'notes',
    ]);
    expect(ids(buildViewModel(base({ tasks, query: 'МОЛОКО', locale: 'ru' })))).toEqual(['moloko']);
  });

  it('treats a blank query as not searching', () => {
    expect(isSearching('   ')).toBe(false);
    expect(isSearching(' a ')).toBe(true);
    expect(buildViewModel(base({ tasks, query: '   ' })).searching).toBe(false);
  });
});

describe('displayTitle', () => {
  it('drops the star prefix', () => {
    expect(displayTitle(makeTask({ title: `${STAR}Pay rent` }))).toBe('Pay rent');
    expect(displayTitle(makeTask({ title: 'Pay rent' }))).toBe('Pay rent');
  });
});
