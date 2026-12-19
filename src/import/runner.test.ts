import { describe, expect, it } from 'vitest';
import { DiscardedError } from '../api/errors';
import { MutationQueue } from '../data/mutationQueue';
import { TaskRepository } from '../data/repository';
import { compareByPosition } from '../domain/position';
import { createApiHarness } from '../test/harness';
import type { ImportPlan, ListChoice, PlannedList, PlannedTask } from './plan';
import { runImport, type ImportProgress } from './runner';

function setup() {
  const harness = createApiHarness({ maxRetries: 1 });
  const repo = new TaskRepository(harness.api, new MutationQueue());
  return { ...harness, repo };
}

const t = (text: string, extra: Partial<PlannedTask> = {}): PlannedTask => ({
  sourceId: text,
  text,
  important: false,
  completed: false,
  children: [],
  ...extra,
});
const list = (name: string, tasks: PlannedTask[], sourceId = name): PlannedList => ({
  sourceId,
  name,
  tasks,
});
const plan = (...lists: PlannedList[]): ImportPlan => ({ source: 'file', lists, report: [] });
const newLists = (...names: string[]): Record<string, ListChoice> =>
  Object.fromEntries(names.map((n) => [n, { mode: 'new', name: n } satisfies ListChoice]));

const ordered = (tasks: { position: string; id: string; title: string; parent?: string }[]) =>
  tasks
    .filter((x) => !x.parent)
    .sort(compareByPosition)
    .map((x) => x.title);

describe('runImport', () => {
  it('creates a new list with tasks in order, with stars, notes, dates, subtasks and completion', async () => {
    const { repo, fake } = setup();
    const outcome = await runImport(
      repo,
      plan(
        list('Imported', [
          t('one', { important: true, notes: 'n', due: '2026-04-01' }),
          t('two', {
            completed: true,
            children: [t('sub a'), t('sub b', { completed: true }), t('sub c')],
          }),
          t('three'),
        ]),
      ),
      newLists('Imported'),
    );

    expect(outcome).toMatchObject({ status: 'completed', createdLists: 1, createdTasks: 6 });
    expect(outcome.entries).toEqual([]);
    const created = fake.getListsSnapshot().find((l) => l.title === 'Imported')!;
    const tasks = fake.getTasksSnapshot(created.id);
    expect(ordered(tasks)).toEqual(['⭐ one', 'two', 'three']);
    const two = tasks.find((x) => x.title === 'two')!;
    expect(two.status).toBe('completed');
    expect(
      tasks
        .filter((x) => x.parent === two.id)
        .sort(compareByPosition)
        .map((x) => [x.title, x.status]),
    ).toEqual([
      ['sub a', 'needsAction'],
      ['sub b', 'completed'],
      ['sub c', 'needsAction'],
    ]);
    expect(tasks.find((x) => x.title === '⭐ one')).toMatchObject({
      notes: 'n',
      due: '2026-04-01T00:00:00.000Z',
    });
  });

  it('marks lists it creates as imported only when the plan says so, and never marks existing lists', async () => {
    const { repo, fake, list: main } = setup();
    await runImport(
      repo,
      plan({ ...list('From Microsoft', [t('a')]), imported: true }, list('From file', [t('b')]), {
        ...list('Appended', [t('c')]),
        imported: true,
      }),
      {
        ...newLists('From Microsoft', 'From file'),
        Appended: { mode: 'existing', listId: main.id },
      },
    );
    const titles = fake.getListsSnapshot().map((l) => l.title);
    expect(titles).toEqual([main.title, '🔄 From Microsoft', 'From file']);
  });

  it('inserts strictly one at a time (write concurrency 1)', async () => {
    const { repo, fake } = setup();
    let active = 0;
    let peak = 0;
    fake.beforeHandle = async (request) => {
      if (request.method !== 'POST') return;
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
    };
    await runImport(repo, plan(list('A', [t('1'), t('2'), t('3')])), newLists('A'));
    expect(peak).toBe(1);
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(4);
  });

  it('appends to an existing list after its last open task', async () => {
    const { repo, fake, list: main } = setup();
    const first = fake.addTask(main.id, { title: 'old 1' });
    fake.addTask(main.id, { title: 'old 2' }, first.id);
    fake.addTask(main.id, { title: 'done', status: 'completed', hidden: true });
    await repo.refreshAll();

    await runImport(repo, plan(list('A', [t('new 1'), t('new 2')])), {
      A: { mode: 'existing', listId: main.id },
    });

    const open = ordered(fake.getTasksSnapshot(main.id).filter((x) => x.status !== 'completed'));
    expect(open).toEqual(['old 1', 'old 2', 'new 1', 'new 2']);
  });

  it('skips duplicates (with their subtasks) only when asked', async () => {
    const { repo, fake, list: main } = setup();
    fake.addTask(main.id, { title: 'Same', due: '2026-04-01T00:00:00.000Z' });
    await repo.refreshAll();
    const data = plan(
      list('A', [t('Same', { due: '2026-04-01', children: [t('child')] }), t('Other')]),
    );
    const choices: Record<string, ListChoice> = { A: { mode: 'existing', listId: main.id } };

    const outcome = await runImport(repo, data, choices, { skipDuplicates: true });
    expect(outcome.createdTasks).toBe(1);
    expect(outcome.entries).toEqual([
      { kind: 'duplicate_skipped', listId: 'A', list: 'A', task: 'Same' },
    ]);
    expect(fake.getTasksSnapshot(main.id)).toHaveLength(2);

    const again = await runImport(repo, data, choices);
    expect(again.createdTasks).toBe(3);
    expect(fake.getTasksSnapshot(main.id)).toHaveLength(5);
  });

  it('skips unticked lists and reports them', async () => {
    const { repo, fake } = setup();
    const outcome = await runImport(repo, plan(list('Keep', [t('x')]), list('Drop', [t('y')])), {
      ...newLists('Keep'),
      Drop: { mode: 'skip' },
    });
    expect(outcome.entries).toEqual([{ kind: 'list_skipped', listId: 'Drop', list: 'Drop' }]);
    expect(fake.getListsSnapshot().map((l) => l.title)).toEqual(['Tasks', 'Keep']);
    const missing = await runImport(repo, plan(list('NoChoice', [t('z')])), {});
    expect(missing.entries[0]).toMatchObject({ kind: 'list_skipped' });
  });

  it('reports progress up to the total', async () => {
    const { repo } = setup();
    const seen: ImportProgress[] = [];
    await runImport(
      repo,
      plan(list('A', [t('1', { children: [t('c')] }), t('2')])),
      newLists('A'),
      {
        onProgress: (p) => seen.push(p),
      },
    );
    expect(seen[0]).toEqual({ done: 0, total: 3 });
    expect(seen.at(-1)).toMatchObject({ done: 3, total: 3, list: 'A' });
  });

  it('can be cancelled between creations', async () => {
    const { repo, fake } = setup();
    const controller = new AbortController();
    const outcome = await runImport(
      repo,
      plan(list('A', [t('1'), t('2'), t('3')])),
      newLists('A'),
      {
        signal: controller.signal,
        onProgress: (p) => {
          if (p.done === 1) controller.abort();
        },
      },
    );
    expect(outcome).toMatchObject({ status: 'cancelled', createdTasks: 1 });
    const created = fake.getListsSnapshot().find((l) => l.title === 'A')!;
    expect(fake.getTasksSnapshot(created.id)).toHaveLength(1);

    const before = new AbortController();
    before.abort();
    const none = await runImport(repo, plan(list('B', [t('1')])), newLists('B'), {
      signal: before.signal,
    });
    expect(none).toMatchObject({ status: 'cancelled', createdLists: 0 });
  });

  it('never replays an ambiguous create: a timed-out POST that was applied yields exactly one task', async () => {
    const { repo, fake } = setup();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/tasks'),
      network: true,
      afterApply: true,
      times: 1,
    });
    const outcome = await runImport(repo, plan(list('A', [t('only'), t('next')])), newLists('A'));
    expect(outcome).toMatchObject({ status: 'completed', createdTasks: 2 });
    const posts = fake.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/tasks'));
    expect(posts).toHaveLength(2);
    const created = fake.getListsSnapshot().find((l) => l.title === 'A')!;
    expect(ordered(fake.getTasksSnapshot(created.id))).toEqual(['only', 'next']);
  });

  it('records a failed task, skips its subtasks, and carries on with the rest', async () => {
    const { repo, fake } = setup();
    fake.fail({
      match: (r) => r.method === 'POST' && /"bad"/.test(JSON.stringify(r.body)),
      status: 400,
    });
    const outcome = await runImport(
      repo,
      plan(list('A', [t('ok 1'), t('bad', { children: [t('kid')] }), t('ok 2')])),
      newLists('A'),
    );
    expect(outcome.status).toBe('completed');
    expect(outcome.createdTasks).toBe(2);
    expect(outcome.entries.map((e) => [e.kind, e.task, e.detail])).toEqual([
      ['task_failed', 'bad', 'bad_request (400)'],
      ['task_skipped', 'kid', 'parent failed'],
    ]);
  });

  it('records an unconfirmed create without retrying it', async () => {
    const { repo, fake } = setup();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/tasks'),
      network: true,
      afterApply: true,
      times: 1,
    });
    fake.fail({
      match: (r) => r.method === 'GET' && /\/tasks$/.test(r.path),
      status: 500,
      times: 20,
    });
    const outcome = await runImport(repo, plan(list('A', [t('lost'), t('after')])), newLists('A'));
    expect(outcome.entries[0]).toMatchObject({ kind: 'task_unconfirmed', task: 'lost' });
    expect(
      fake.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/tasks')),
    ).toHaveLength(outcome.createdTasks + 1);
  });

  it('reports a list that cannot be created and moves on', async () => {
    const { repo, fake } = setup();
    fake.fail({
      match: (r) =>
        r.method === 'POST' &&
        r.path.endsWith('/users/@me/lists') &&
        /Broken/.test(JSON.stringify(r.body)),
      status: 400,
    });
    const outcome = await runImport(
      repo,
      plan(list('Broken', [t('1'), t('2', { children: [t('c')] })]), list('Fine', [t('3')])),
      newLists('Broken', 'Fine'),
      { onProgress: () => undefined },
    );
    expect(outcome.createdLists).toBe(1);
    expect(outcome.createdTasks).toBe(1);
    expect(outcome.entries).toEqual([
      { kind: 'list_failed', listId: 'Broken', list: 'Broken', detail: 'bad_request (400)' },
    ]);
  });

  it('keeps a task that could not be marked completed and reports it', async () => {
    const { repo, fake } = setup();
    fake.fail({ match: (r) => r.method === 'PATCH', status: 400, times: 10 });
    const outcome = await runImport(
      repo,
      plan(list('A', [t('done', { completed: true, children: [t('s', { completed: true })] })])),
      newLists('A'),
    );
    expect(outcome.createdTasks).toBe(2);
    expect(outcome.entries.map((e) => e.kind)).toEqual(['task_failed', 'task_failed']);
  });

  it('stops after too many consecutive failures', async () => {
    const { repo, fake } = setup();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/tasks'),
      status: 400,
      times: 100,
    });
    const tasks = Array.from({ length: 10 }, (_, i) => t(`t${i}`));
    const outcome = await runImport(repo, plan(list('A', tasks)), newLists('A'), {
      maxConsecutiveFailures: 3,
    });
    expect(outcome.status).toBe('stopped');
    expect(outcome.entries).toHaveLength(3);
    expect(
      fake.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/tasks')),
    ).toHaveLength(3);
  });

  it('stops instead of waiting when the sign-in expires mid-import', async () => {
    const { repo, fake, auth } = setup();
    fake.fail({ match: (r) => r.method === 'POST' && r.path.endsWith('/tasks'), status: 401 });
    const outcome = await runImport(repo, plan(list('A', [t('1'), t('2')])), newLists('A'));
    expect(outcome.status).toBe('stopped');
    expect(outcome.entries).toEqual([
      { kind: 'task_unconfirmed', listId: 'A', list: 'A', task: '1', detail: 'sign-in required' },
    ]);
    expect(auth.unauthorized).toBe(1);
  });

  it('stops without starting when writes are already parked, and when a list or completion is parked', async () => {
    const { repo, fake } = setup();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/users/@me/lists'),
      status: 401,
    });
    const listParked = await runImport(repo, plan(list('A', [t('1')])), newLists('A'));
    expect(listParked).toMatchObject({ status: 'stopped', createdLists: 0, entries: [] });

    // The repository is still parked from the failed list creation.
    const before = fake.requests.length;
    const alreadyParked = await runImport(repo, plan(list('B', [t('1')])), newLists('B'));
    expect(alreadyParked.status).toBe('stopped');
    expect(fake.requests.length).toBe(before);

    const second = setup();
    second.fake.fail({ match: (r) => r.method === 'PATCH', status: 401 });
    const completionParked = await runImport(
      second.repo,
      plan(list('C', [t('done', { completed: true })])),
      newLists('C'),
    );
    expect(completionParked).toMatchObject({ status: 'stopped', createdTasks: 1, entries: [] });
  });

  it('stops when pending work is discarded (sign-out or account switch)', async () => {
    const { repo } = setup();
    const stub = {
      createList: () => Promise.reject(new DiscardedError()),
      createTask: repo.createTask.bind(repo),
      setCompleted: repo.setCompleted.bind(repo),
      getSnapshot: repo.getSnapshot,
      subscribe: repo.subscribe,
    };
    const outcome = await runImport(stub, plan(list('A', [t('1')])), newLists('A'));
    expect(outcome.status).toBe('stopped');
  });

  it('describes validation and unexpected errors without leaking user text', async () => {
    const { repo } = setup();
    const stub = {
      createList: repo.createList.bind(repo),
      createTask: () => Promise.reject(new Error('boom with secret text')),
      setCompleted: repo.setCompleted.bind(repo),
      getSnapshot: repo.getSnapshot,
      subscribe: repo.subscribe,
    };
    const outcome = await runImport(stub, plan(list('A', [t('1')])), newLists('A'));
    expect(outcome.entries[0]!.detail).toBe('Error');
    const invalid = await runImport(repo, plan(list('B', [t('x'.repeat(2000))])), newLists('B'));
    expect(invalid.entries[0]!.detail).toBe('invalid: too_long');
  });
});
