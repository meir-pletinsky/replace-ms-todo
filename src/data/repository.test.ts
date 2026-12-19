import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  CreateNotAppliedError,
  DiscardedError,
  isApiError,
  UnconfirmedCreateError,
} from '../api/errors';
import type { TasksApi } from '../api/tasksClient';
import { compareByPosition } from '../domain/position';
import { MAX_LIST_NAME_LENGTH } from '../domain/listMarker';
import type { FakeTasksServer } from '../fake/fakeTasksServer';
import { createApiHarness, type HarnessOptions } from '../test/harness';
import { MutationQueue } from './mutationQueue';
import { TaskRepository } from './repository';

function setup(options: HarnessOptions = {}) {
  const harness = createApiHarness({ maxRetries: 2, ...options });
  const queue = new MutationQueue();
  let clock = 1_000;
  const repo = new TaskRepository(harness.api, queue, () => clock);
  return { ...harness, queue, repo, advance: (ms: number) => (clock += ms) };
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const isTasksGet = (r: { method: string; path: string }) =>
  r.method === 'GET' && /\/lists\/[^/]+\/tasks$/.test(r.path);
const patches = (fake: { requests: { method: string; body?: unknown }[] }) =>
  fake.requests.filter((r) => r.method === 'PATCH');
const titles = (repo: TaskRepository) =>
  repo
    .getSnapshot()
    .tasks.toSorted(compareByPosition)
    .map((t) => t.title);

describe('refresh (tests 11, 19, 31)', () => {
  it('loads every list and every page and marks the snapshot complete', async () => {
    const { repo, fake, list } = setup();
    const second = fake.addList('Second', { id: 'L2' });
    for (let i = 0; i < 230; i += 1) fake.addTask(list.id, { title: `T${i}` });
    fake.addTask(second.id, { title: 'Done elsewhere', status: 'completed', hidden: true });
    expect(repo.getSnapshot()).toMatchObject({ loaded: false, complete: false, sync: 'idle' });

    const result = await repo.refreshAll();

    expect(result).toEqual({ ok: true, failedLists: [] });
    const snap = repo.getSnapshot();
    expect(snap.tasks).toHaveLength(231);
    expect(snap.lists.map((l) => l.id)).toEqual(['L1', 'L2']);
    expect(snap).toMatchObject({
      loaded: true,
      complete: true,
      sync: 'idle',
      lastRefreshed: 1_000,
    });
    expect(snap.listStatus).toEqual({ L1: 'loaded', L2: 'loaded' });
    expect(repo.getTask('L2', snap.tasks.find((t) => t.listId === 'L2')!.id)?.hidden).toBe(true);
  });

  it('swaps the snapshot atomically, only after every list has arrived', async () => {
    const { repo, fake, list } = setup();
    fake.addList('Second', { id: 'L2' });
    fake.addTask(list.id, { title: 'one' });
    const gate = deferred();
    fake.beforeHandle = async (r) => {
      if (isTasksGet(r) && r.path.includes('/L2/')) await gate.promise;
    };
    const refreshing = repo.refreshAll();
    await vi.waitFor(() =>
      expect(fake.requests.some((r) => r.path.includes('/lists/L1/tasks'))).toBe(true),
    );
    expect(repo.getSnapshot()).toMatchObject({ tasks: [], loaded: false, sync: 'updating' });
    gate.release();
    await refreshing;
    expect(repo.getSnapshot().tasks).toHaveLength(1);
  });

  it('is single-flight', async () => {
    const { repo, fake } = setup();
    const a = repo.refreshAll();
    const b = repo.refreshAll();
    expect(b).toBe(a);
    await a;
    expect(fake.requests.filter((r) => r.path.endsWith('/users/@me/lists'))).toHaveLength(1);
  });

  it('flags a failed list instead of showing it as empty and keeps stale data (test 11)', async () => {
    const { repo, fake, list } = setup();
    const broken = fake.addList('Broken', { id: 'L2' });
    fake.addTask(list.id, { title: 'ok' });
    fake.addTask(broken.id, { title: 'stale' });
    await repo.refreshAll();
    expect(repo.getSnapshot().complete).toBe(true);

    fake.fail({ match: (r) => r.path.includes('/L2/tasks'), status: 500, times: 10 });
    fake.externalEdit(list.id, fake.getTasksSnapshot(list.id)[0]!.id, { title: 'ok2' });
    const result = await repo.refreshAll();

    expect(result).toMatchObject({ ok: false, failedLists: ['L2'] });
    const snap = repo.getSnapshot();
    expect(snap.listStatus).toEqual({ L1: 'loaded', L2: 'failed' });
    expect(snap.complete).toBe(false);
    expect(snap.sync).toBe('error');
    expect(snap.tasks.map((t) => t.title).toSorted()).toEqual(['ok2', 'stale']);

    fake.clearFaults();
    expect(await repo.refreshList('L2')).toMatchObject({ ok: true });
    expect(repo.getSnapshot()).toMatchObject({ complete: true, sync: 'idle' });
  });

  it('never presents a never-loaded failed list as empty', async () => {
    const { repo, fake } = setup();
    fake.fail({ match: (r) => r.path.includes('/L1/tasks'), status: 500, times: 10 });
    const result = await repo.refreshAll();
    expect(result.ok).toBe(false);
    expect(repo.getSnapshot()).toMatchObject({
      loaded: true,
      complete: false,
      listStatus: { L1: 'failed' },
    });
  });

  it('keeps the old snapshot when the list of lists cannot be fetched', async () => {
    const { repo, fake, list } = setup();
    fake.addTask(list.id, { title: 'keep me' });
    await repo.refreshAll();
    fake.fail({ match: (r) => r.path.endsWith('/users/@me/lists'), status: 500, times: 10 });
    const result = await repo.refreshAll();
    expect(result).toMatchObject({ ok: false, failedLists: [] });
    expect(titles(repo)).toEqual(['keep me']);
    expect(repo.getSnapshot().sync).toBe('error');
  });

  it('drops lists that no longer exist and removes externally deleted tasks', async () => {
    const { repo, fake, list } = setup();
    const gone = fake.addList('Gone', { id: 'L2' });
    const task = fake.addTask(list.id, { title: 'bye' });
    fake.addTask(gone.id, { title: 'x' });
    await repo.refreshAll();
    fake.externalDelete(list.id, task.id);
    fake.fail({ match: (r) => r.method === 'GET' && r.path.endsWith('/L2/tasks'), status: 404 });
    expect(await repo.refreshList('L2')).toMatchObject({ ok: true });
    expect(repo.getSnapshot().lists.map((l) => l.id)).toEqual(['L1']);
    expect(repo.getSnapshot().tasks.map((t) => t.title)).toEqual(['bye']);
    await repo.refreshAll();
    expect(repo.getSnapshot().tasks.map((t) => t.title)).toEqual(['x']);
  });

  it('does not overwrite a change made while a refresh was in flight', async () => {
    const { fake, api, list, queue } = setup();
    const a = fake.addTask(list.id, { title: 'a' });
    const b = fake.addTask(list.id, { title: 'b' });

    // A TasksApi whose list reads return a stale result, delivered after the user's changes.
    let hold: Promise<void> = Promise.resolve();
    const fetched = deferred();
    const slow = Object.assign(Object.create(api) as TasksApi, {
      listTasks: async (listId: string, signal?: AbortSignal) => {
        const result = await api.listTasks(listId, signal);
        fetched.release();
        await hold;
        return result;
      },
    });
    const repo = new TaskRepository(slow, queue);
    await repo.refreshAll();

    const gate = deferred();
    hold = gate.promise;
    const refreshing = repo.refreshAll();
    await fetched.promise;
    await repo.setCompleted(list.id, a.id, true);
    await repo.deleteTask(list.id, b.id);
    const created = await repo.createTask(list.id, { text: 'new' });
    gate.release();
    await refreshing;
    const byId = new Map(repo.getSnapshot().tasks.map((t) => [t.id, t]));
    expect(byId.get(a.id)?.status).toBe('completed');
    expect(byId.has(b.id)).toBe(false);
    expect(byId.has(created.id)).toBe(true);
  });

  it('discards a refresh that finishes after purge', async () => {
    const { repo, fake, list } = setup();
    fake.addTask(list.id, { title: 'old account' });
    const gate = deferred();
    fake.beforeHandle = async (r) => {
      if (isTasksGet(r)) await gate.promise;
    };
    const refreshing = repo.refreshAll();
    await vi.waitFor(() => expect(fake.requests.length).toBeGreaterThan(1));
    repo.purge();
    gate.release();
    expect(await refreshing).toMatchObject({ ok: false, discarded: true });
    expect(repo.getSnapshot()).toMatchObject({ tasks: [], lists: [], loaded: false, sync: 'idle' });
  });
});

describe('snapshot', () => {
  it('is stable between changes and notifies subscribers', async () => {
    const { repo } = setup();
    const listener = vi.fn();
    const unsubscribe = repo.subscribe(listener);
    const first = repo.getSnapshot();
    expect(repo.getSnapshot()).toBe(first);
    await repo.refreshAll();
    expect(listener).toHaveBeenCalled();
    expect(repo.getSnapshot()).not.toBe(first);
    unsubscribe();
    const calls = listener.mock.calls.length;
    repo.purge();
    expect(listener.mock.calls.length).toBe(calls);
  });
});

describe('creating tasks (tests 12, 20, 37)', () => {
  it('creates normal and important tasks first among siblings and trims the typed text', async () => {
    const { repo, fake, list } = setup();
    await repo.refreshAll();
    await repo.createTask(list.id, { text: '  plain  ', notes: ' note ' });
    const star = await repo.createTask(list.id, {
      text: 'urgent',
      important: true,
      due: '2026-12-18',
    });
    expect(star.title).toBe('⭐ urgent');
    expect(titles(repo)).toEqual(['⭐ urgent', 'plain']);
    const stored = fake.getTasksSnapshot(list.id).find((t) => t.id === star.id);
    expect(stored).toMatchObject({ title: '⭐ urgent', due: '2026-12-18T00:00:00.000Z' });
    expect(fake.getTasksSnapshot(list.id).find((t) => t.title === 'plain')?.notes).toBe('note');
  });

  it('preserves order with a previous chain and creates subtasks', async () => {
    const { repo, list } = setup();
    await repo.refreshAll();
    const a = await repo.createTask(list.id, { text: 'A' });
    const b = await repo.createTask(list.id, { text: 'B', previous: a.id });
    await repo.createTask(list.id, { text: 'C', previous: b.id });
    const s1 = await repo.createTask(list.id, { text: 'sub1', parent: a.id });
    await repo.createTask(list.id, { text: 'sub2', parent: a.id, previous: s1.id });
    expect(titles(repo).filter((t) => !t.startsWith('sub'))).toEqual(['A', 'B', 'C']);
    expect(repo.getSnapshot().tasks.filter((t) => t.parent === a.id)).toHaveLength(2);
  });

  it('validates before calling the API', async () => {
    const { repo, fake, list } = setup();
    await repo.refreshAll();
    const sub = await repo.createTask(list.id, { text: 'parent' });
    const child = await repo.createTask(list.id, { text: 'child', parent: sub.id });
    const calls = fake.requests.length;
    await expect(repo.createTask(list.id, { text: '   ' })).rejects.toMatchObject({
      reason: 'empty',
    });
    await expect(repo.createTask(list.id, { text: 'x'.repeat(1030) })).rejects.toMatchObject({
      reason: 'too_long',
    });
    await expect(
      repo.createTask(list.id, { text: 'ok', notes: 'n'.repeat(9000) }),
    ).rejects.toMatchObject({
      reason: 'too_long',
    });
    await expect(repo.createTask(list.id, { text: 'ok', due: '2026-02-31' })).rejects.toMatchObject(
      {
        reason: 'invalid_date',
      },
    );
    await expect(repo.createTask(list.id, { text: 'ok', parent: child.id })).rejects.toMatchObject({
      reason: 'invalid_parent',
    });
    await expect(repo.createTask(list.id, { text: 'ok', parent: 'nope' })).rejects.toMatchObject({
      reason: 'invalid_parent',
    });
    expect(fake.requests.length).toBe(calls);
  });

  it('adopts the created task after a lost response and never duplicates (test 20)', async () => {
    const { repo, fake, list } = setup();
    await repo.refreshAll();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/tasks'),
      network: true,
      afterApply: true,
    });
    const created = await repo.createTask(list.id, { text: 'once', important: true });
    expect(created.title).toBe('⭐ once');
    expect(fake.getTasksSnapshot(list.id)).toHaveLength(1);
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(repo.getSnapshot().tasks.map((t) => t.id)).toEqual([created.id]);
  });

  it('reports a verified non-creation without retrying the POST', async () => {
    const { repo, fake, list } = setup();
    await repo.refreshAll();
    fake.fail({ match: (r) => r.method === 'POST' && r.path.endsWith('/tasks'), status: 503 });
    await expect(repo.createTask(list.id, { text: 'never' })).rejects.toBeInstanceOf(
      CreateNotAppliedError,
    );
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(fake.getTasksSnapshot(list.id)).toHaveLength(0);
    expect(repo.getSnapshot().sync).toBe('error');
    await repo.createTask(list.id, { text: 'again' });
    expect(repo.getSnapshot().sync).toBe('idle');
  });

  it('reports an unconfirmed creation when the list cannot be re-read', async () => {
    const { repo, fake, list } = setup();
    await repo.refreshAll();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/tasks'),
      network: true,
      afterApply: true,
    });
    fake.fail({ match: isTasksGet, status: 500, times: 10 });
    await expect(repo.createTask(list.id, { text: 'maybe' })).rejects.toBeInstanceOf(
      UnconfirmedCreateError,
    );
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('does not match a pre-existing identical task as the created one', async () => {
    const { repo, fake, list } = setup();
    fake.addTask(list.id, { title: 'same' });
    await repo.refreshAll();
    fake.fail({ match: (r) => r.method === 'POST', status: 503 });
    await expect(repo.createTask(list.id, { text: 'same' })).rejects.toBeInstanceOf(
      CreateNotAppliedError,
    );
  });
});

describe('star (tests 3, 7, 33)', () => {
  it('shows the star at once, patches only the title and keeps other text', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'Buy milk', notes: 'keep' });
    await repo.refreshAll();
    const pending = repo.setStar(list.id, task.id, true);
    expect(repo.getTask(list.id, task.id)?.title).toBe('⭐ Buy milk');
    await pending;
    expect(fake.getTaskSnapshot(list.id, task.id)).toMatchObject({
      title: '⭐ Buy milk',
      notes: 'keep',
    });
    expect(patches(fake)[0]?.body).toEqual({ title: '⭐ Buy milk' });
    await repo.setStar(list.id, task.id, false);
    expect(fake.getTaskSnapshot(list.id, task.id)?.title).toBe('Buy milk');
  });

  it('re-reads the title first so a native edit is not clobbered', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'old title' });
    await repo.refreshAll();
    fake.externalEdit(list.id, task.id, { title: 'edited natively' });
    await repo.setStar(list.id, task.id, true);
    expect(fake.getTaskSnapshot(list.id, task.id)?.title).toBe('⭐ edited natively');
    expect(repo.getTask(list.id, task.id)?.title).toBe('⭐ edited natively');
  });

  it('skips the write when the server already has the desired state', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    fake.externalEdit(list.id, task.id, { title: '⭐ x' });
    await repo.setStar(list.id, task.id, true);
    expect(patches(fake)).toHaveLength(0);
    expect(repo.getTask(list.id, task.id)?.title).toBe('⭐ x');
  });

  it('reverts the optimistic star when the write fails', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    fake.fail({ match: (r) => r.method === 'PATCH', status: 400 });
    const pending = repo.setStar(list.id, task.id, true);
    expect(repo.getTask(list.id, task.id)?.title).toBe('⭐ x');
    await expect(pending).rejects.toBeInstanceOf(ApiError);
    expect(repo.getTask(list.id, task.id)?.title).toBe('x');
    expect(repo.getSnapshot().sync).toBe('error');
  });

  it('refuses to star empty text and over-long titles without any request', async () => {
    const { repo, fake, list } = setup();
    const empty = fake.addTask(list.id, { title: '' });
    const long = fake.addTask(list.id, { title: 'x'.repeat(1024) });
    await repo.refreshAll();
    const calls = fake.requests.length;
    await expect(repo.setStar(list.id, empty.id, true)).rejects.toMatchObject({ reason: 'empty' });
    await expect(repo.setStar(list.id, long.id, true)).rejects.toMatchObject({
      reason: 'too_long',
    });
    await expect(repo.setStar(list.id, 'missing', true)).rejects.toMatchObject({
      reason: 'missing',
    });
    expect(fake.requests.length).toBe(calls);
  });

  it('reverts when the title becomes invalid on the server before the write', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    fake.externalEdit(list.id, task.id, { title: '' });
    await expect(repo.setStar(list.id, task.id, true)).rejects.toMatchObject({ reason: 'empty' });
    expect(repo.getTask(list.id, task.id)?.title).toBe('x');
  });
});

describe('field edits (tests 12, 30)', () => {
  it('renames while preserving the star found on the server', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'plain' });
    await repo.refreshAll();
    fake.externalEdit(list.id, task.id, { title: '⭐ plain' });
    await repo.renameTask(list.id, task.id, '  renamed ');
    expect(fake.getTaskSnapshot(list.id, task.id)?.title).toBe('⭐ renamed');
    expect(repo.getTask(list.id, task.id)?.title).toBe('⭐ renamed');
    await expect(repo.renameTask(list.id, task.id, '  ')).rejects.toMatchObject({
      reason: 'empty',
    });
    await expect(repo.renameTask(list.id, task.id, 'y'.repeat(1030))).rejects.toMatchObject({
      reason: 'too_long',
    });
  });

  it('skips the rename write when nothing changes and rejects a too-long result', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'same' });
    await repo.refreshAll();
    await repo.renameTask(list.id, task.id, 'same');
    expect(patches(fake)).toHaveLength(0);
    fake.externalEdit(list.id, task.id, { title: '⭐ same' });
    await expect(repo.renameTask(list.id, task.id, 'z'.repeat(1023))).rejects.toMatchObject({
      reason: 'too_long',
    });
    expect(repo.getTask(list.id, task.id)?.title).toBe('same');
  });

  it('completes and reopens, sending completed:null on reopen (test 30)', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    const pending = repo.setCompleted(list.id, task.id, true);
    expect(repo.getTask(list.id, task.id)?.status).toBe('completed');
    await pending;
    expect(patches(fake)[0]?.body).toEqual({ status: 'completed' });
    expect(fake.getTaskSnapshot(list.id, task.id)?.completed).toBeDefined();
    expect(repo.getTask(list.id, task.id)?.completed).toBeDefined();

    await repo.setCompleted(list.id, task.id, false);
    expect(patches(fake)[1]?.body).toEqual({ status: 'needsAction', completed: null });
    expect(repo.getTask(list.id, task.id)).not.toHaveProperty('completed');
    expect(fake.getTaskSnapshot(list.id, task.id)?.status).toBe('needsAction');
  });

  it('sets and clears notes and the due date with null (test 30)', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    await repo.setNotes(list.id, task.id, 'hello');
    await repo.setDue(list.id, task.id, '2026-12-18');
    expect(fake.getTaskSnapshot(list.id, task.id)).toMatchObject({
      notes: 'hello',
      due: '2026-12-18T00:00:00.000Z',
    });
    expect(repo.getTask(list.id, task.id)?.due).toBe('2026-12-18T00:00:00.000Z');
    await repo.setNotes(list.id, task.id, '   ');
    await repo.setDue(list.id, task.id, null);
    expect(patches(fake).map((p) => p.body)).toEqual([
      { notes: 'hello' },
      { due: '2026-12-18T00:00:00.000Z' },
      { notes: null },
      { due: null },
    ]);
    expect(repo.getTask(list.id, task.id)).not.toHaveProperty('due');
    expect(repo.getTask(list.id, task.id)).not.toHaveProperty('notes');
    await expect(repo.setDue(list.id, task.id, 'soon')).rejects.toMatchObject({
      reason: 'invalid_date',
    });
    await expect(repo.setNotes(list.id, task.id, 'n'.repeat(9000))).rejects.toMatchObject({
      reason: 'too_long',
    });
  });

  it('reverts only the fields it changed when a write fails', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x', notes: 'n' });
    await repo.refreshAll();
    fake.fail({ match: (r) => r.method === 'PATCH', status: 400 });
    const failing = repo.setNotes(list.id, task.id, 'changed');
    const ok = repo.setDue(list.id, task.id, '2026-01-02');
    await expect(failing).rejects.toBeInstanceOf(ApiError);
    await ok;
    expect(repo.getTask(list.id, task.id)).toMatchObject({
      notes: 'n',
      due: '2026-01-02T00:00:00.000Z',
    });
  });

  it('removes a task that no longer exists after a 404 (test 20)', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    fake.externalDelete(list.id, task.id);
    await expect(repo.setCompleted(list.id, task.id, true)).rejects.toMatchObject({
      kind: 'not_found',
    });
    expect(repo.getTask(list.id, task.id)).toBeUndefined();
  });

  it('treats an already deleted task as deleted and drops its subtasks locally', async () => {
    const { repo, fake, list } = setup();
    const parent = fake.addTask(list.id, { title: 'p' });
    fake.addTask(list.id, { title: 'c', parent: parent.id });
    const lone = fake.addTask(list.id, { title: 'lone' });
    await repo.refreshAll();
    fake.externalDelete(list.id, lone.id);
    await repo.deleteTask(list.id, lone.id);
    await repo.deleteTask(list.id, parent.id);
    expect(repo.getSnapshot().tasks).toEqual([]);
    expect(fake.getTasksSnapshot(list.id)).toEqual([]);
  });
});

describe('ordering and moving (tests 14, 15, 34)', () => {
  it('reorders server-first and re-reads positions', async () => {
    const { repo, fake, list } = setup();
    const a = fake.addTask(list.id, { title: 'a' });
    const b = fake.addTask(list.id, { title: 'b' }, a.id);
    fake.addTask(list.id, { title: 'c' }, b.id);
    await repo.refreshAll();
    await repo.moveTask(list.id, a.id, { previous: b.id });
    expect(titles(repo)).toEqual(['b', 'a', 'c']);
    expect(
      fake
        .getTasksSnapshot(list.id)
        .toSorted(compareByPosition)
        .map((t) => t.title),
    ).toEqual(['b', 'a', 'c']);
  });

  it('nests a task under a parent and moves it out again', async () => {
    const { repo, fake, list } = setup();
    const a = fake.addTask(list.id, { title: 'a' });
    const b = fake.addTask(list.id, { title: 'b' }, a.id);
    await repo.refreshAll();
    await repo.moveTask(list.id, b.id, { parent: a.id });
    expect(repo.getTask(list.id, b.id)?.parent).toBe(a.id);
    await repo.moveTask(list.id, b.id, { previous: a.id });
    expect(repo.getTask(list.id, b.id)?.parent).toBeUndefined();
  });

  it('removes the stale record when the moved task is gone', async () => {
    const { repo, fake, list } = setup();
    const a = fake.addTask(list.id, { title: 'a' });
    await repo.refreshAll();
    fake.externalDelete(list.id, a.id);
    await expect(repo.moveTask(list.id, a.id, {})).rejects.toMatchObject({ kind: 'not_found' });
    expect(repo.getTask(list.id, a.id)).toBeUndefined();
  });

  it('moves between lists and refreshes both', async () => {
    const { repo, fake, list } = setup();
    const other = fake.addList('Other', { id: 'L2' });
    const task = fake.addTask(list.id, { title: 'travel' });
    await repo.refreshAll();
    await repo.moveToList(list.id, task.id, other.id);
    expect(fake.getTasksSnapshot(list.id)).toEqual([]);
    expect(fake.getTasksSnapshot(other.id).map((t) => t.title)).toEqual(['travel']);
    expect(repo.getSnapshot().tasks.map((t) => [t.listId, t.title])).toEqual([['L2', 'travel']]);
    await repo.moveToList(other.id, repo.getSnapshot().tasks[0]!.id, other.id);
  });

  it('clears completed tasks and re-reads the list', async () => {
    const { repo, fake, list } = setup();
    fake.addTask(list.id, { title: 'done', status: 'completed' });
    fake.addTask(list.id, { title: 'open' });
    await repo.refreshAll();
    await repo.clearCompleted(list.id);
    const done = repo.getSnapshot().tasks.find((t) => t.title === 'done');
    expect(done?.hidden).toBe(true);
    expect(repo.getSnapshot().tasks.find((t) => t.title === 'open')?.hidden).toBeUndefined();
  });

  it('serialises writes for one list in call order', async () => {
    const { repo, fake, list } = setup();
    const a = fake.addTask(list.id, { title: 'a' });
    const b = fake.addTask(list.id, { title: 'b' });
    await repo.refreshAll();
    let running = 0;
    let maxRunning = 0;
    const order: string[] = [];
    fake.beforeHandle = async (r) => {
      if (r.method !== 'PATCH') return;
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      order.push(String((r.body as { notes?: string }).notes));
      await new Promise((resolve) => setTimeout(resolve, 15));
      running -= 1;
    };
    await Promise.all([
      repo.setNotes(list.id, a.id, '1'),
      repo.setNotes(list.id, b.id, '2'),
      repo.setNotes(list.id, a.id, '3'),
    ]);
    expect(maxRunning).toBe(1);
    expect(order).toEqual(['1', '2', '3']);
  });
});

describe('lists (tests 13, 20)', () => {
  it('creates, renames and deletes lists', async () => {
    const { repo, fake } = setup();
    await repo.refreshAll();
    const created = await repo.createList('  Groceries ');
    expect(fake.getListsSnapshot().map((l) => l.title)).toContain('Groceries');
    expect(repo.getSnapshot().listStatus[created.id]).toBe('loaded');
    await repo.renameList(created.id, 'Shopping');
    expect(repo.getSnapshot().lists.find((l) => l.id === created.id)?.title).toBe('Shopping');
    await repo.deleteList(created.id);
    expect(repo.getSnapshot().lists.map((l) => l.id)).toEqual(['L1']);
    await repo.deleteList(created.id);
    await expect(repo.createList('  ')).rejects.toMatchObject({ reason: 'empty' });
    await expect(repo.createList('t'.repeat(2000))).rejects.toMatchObject({ reason: 'too_long' });
  });

  it('drops a list that was deleted elsewhere when renaming it fails with 404', async () => {
    const { repo, fake } = setup();
    const other = fake.addList('Other', { id: 'L2' });
    await repo.refreshAll();
    fake.fail({ match: (r) => r.method === 'PATCH', status: 404 });
    await expect(repo.renameList(other.id, 'x')).rejects.toMatchObject({ kind: 'not_found' });
    expect(repo.getSnapshot().lists.map((l) => l.id)).toEqual(['L1']);
  });

  it('reconciles an ambiguous list creation without duplicating it', async () => {
    const { repo, fake } = setup();
    await repo.refreshAll();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/users/@me/lists'),
      network: true,
      afterApply: true,
    });
    const created = await repo.createList('Once');
    expect(fake.getListsSnapshot().filter((l) => l.title === 'Once')).toHaveLength(1);
    expect(repo.getSnapshot().lists.map((l) => l.id)).toContain(created.id);

    fake.fail({ match: (r) => r.method === 'POST', status: 503 });
    await expect(repo.createList('Never')).rejects.toBeInstanceOf(CreateNotAppliedError);
    fake.fail({
      match: (r) => r.method === 'POST',
      network: true,
      afterApply: true,
    });
    fake.fail({
      match: (r) => r.path.endsWith('/users/@me/lists') && r.method === 'GET',
      status: 500,
      times: 10,
    });
    await expect(repo.createList('Maybe')).rejects.toBeInstanceOf(UnconfirmedCreateError);
  });
});

describe('imported-from-Microsoft list marker', () => {
  const googleTitle = (fake: FakeTasksServer, id: string) =>
    fake.getListsSnapshot().find((l) => l.id === id)?.title;

  it('shows display names and the flag in the snapshot while Google keeps the raw title', async () => {
    const { repo, fake } = setup();
    fake.addList('🔄 Groceries', { id: 'L2' });
    fake.addList('🔄 🔄 Odd', { id: 'L3' });
    await repo.refreshAll();

    expect(repo.getSnapshot().lists.map((l) => [l.title, l.imported])).toEqual([
      ['Tasks', false],
      ['Groceries', true],
      ['🔄 Odd', true],
    ]);
    expect(googleTitle(fake, 'L2')).toBe('🔄 Groceries');
  });

  it('keeps the marker when a list is renamed, and a typed marker never adds one', async () => {
    const { repo, fake } = setup();
    fake.addList('🔄 Groceries', { id: 'L2' });
    await repo.refreshAll();

    await repo.renameList('L2', '  Shopping ');
    expect(googleTitle(fake, 'L2')).toBe('🔄 Shopping');
    expect(repo.getSnapshot().lists.find((l) => l.id === 'L2')).toMatchObject({
      title: 'Shopping',
      imported: true,
    });

    await repo.renameList('L1', '🔄 Home');
    expect(googleTitle(fake, 'L1')).toBe('Home');
    expect(repo.getSnapshot().lists.find((l) => l.id === 'L1')?.imported).toBe(false);
  });

  it('creates plain lists by default and marked lists on request, never doubling the marker', async () => {
    const { repo, fake } = setup();
    await repo.refreshAll();

    const plain = await repo.createList('  Plain ');
    const marked = await repo.createList(' 🔄 Marked ', { imported: true });
    expect(googleTitle(fake, plain.id)).toBe('Plain');
    expect(googleTitle(fake, marked.id)).toBe('🔄 Marked');
    expect(marked).toMatchObject({ title: 'Marked', imported: true });
    expect(repo.getSnapshot().lists.find((l) => l.id === marked.id)).toMatchObject({
      title: 'Marked',
      imported: true,
    });
  });

  it('reconciles an ambiguous marked-list creation without duplicating it', async () => {
    const { repo, fake } = setup();
    await repo.refreshAll();
    fake.fail({
      match: (r) => r.method === 'POST' && r.path.endsWith('/users/@me/lists'),
      network: true,
      afterApply: true,
    });
    const created = await repo.createList('Once', { imported: true });
    expect(fake.getListsSnapshot().filter((l) => l.title === '🔄 Once')).toHaveLength(1);
    expect(created).toMatchObject({ title: 'Once', imported: true });
  });

  it('toggles the marker server-first, idempotently, and leaves other lists alone', async () => {
    const { repo, fake } = setup();
    fake.addList('Groceries', { id: 'L2' });
    await repo.refreshAll();
    const writes = () => fake.requests.filter((r) => r.method === 'PATCH').length;

    await repo.setListImported('L2', true);
    expect(googleTitle(fake, 'L2')).toBe('🔄 Groceries');
    expect(repo.getSnapshot().lists.find((l) => l.id === 'L2')).toMatchObject({
      title: 'Groceries',
      imported: true,
    });
    expect(googleTitle(fake, 'L1')).toBe('Tasks');

    const before = writes();
    await repo.setListImported('L2', true);
    expect(writes()).toBe(before);

    await repo.setListImported('L2', false);
    expect(googleTitle(fake, 'L2')).toBe('Groceries');
    expect(repo.getSnapshot().lists.find((l) => l.id === 'L2')?.imported).toBe(false);
  });

  it('does not change the shown state when the server refuses, and drops a vanished list', async () => {
    const { repo, fake } = setup();
    fake.addList('Groceries', { id: 'L2' });
    await repo.refreshAll();

    fake.fail({ match: (r) => r.method === 'PATCH', status: 400 });
    await expect(repo.setListImported('L2', true)).rejects.toBeInstanceOf(ApiError);
    expect(repo.getSnapshot().lists.find((l) => l.id === 'L2')?.imported).toBe(false);
    expect(googleTitle(fake, 'L2')).toBe('Groceries');

    fake.fail({ match: (r) => r.method === 'PATCH', status: 404 });
    await expect(repo.setListImported('L2', true)).rejects.toMatchObject({ kind: 'not_found' });
    expect(repo.getSnapshot().lists.map((l) => l.id)).toEqual(['L1']);
    await expect(repo.setListImported('missing', true)).rejects.toMatchObject({
      reason: 'missing',
    });
  });

  it('counts the marker against the title limit', async () => {
    const { repo, fake } = setup();
    fake.addList(`🔄 ${'a'.repeat(MAX_LIST_NAME_LENGTH)}`, { id: 'L2' });
    fake.addList('b'.repeat(MAX_LIST_NAME_LENGTH + 1), { id: 'L3' });
    await repo.refreshAll();

    await expect(repo.renameList('L2', 'a'.repeat(MAX_LIST_NAME_LENGTH + 1))).rejects.toMatchObject(
      { reason: 'too_long' },
    );
    await expect(repo.setListImported('L3', true)).rejects.toMatchObject({ reason: 'too_long' });
    await expect(
      repo.createList('c'.repeat(MAX_LIST_NAME_LENGTH + 1), { imported: true }),
    ).rejects.toMatchObject({ reason: 'too_long' });
    await expect(repo.createList('c'.repeat(MAX_LIST_NAME_LENGTH + 1))).resolves.toBeDefined();
  });
});

describe('authentication and account changes (test 32)', () => {
  it('parks writes on 401 and replays each exactly once after reconnecting', async () => {
    const { repo, fake, list, auth, queue } = setup();
    await repo.refreshAll();
    auth.token = 'expired';
    const created = repo.createTask(list.id, { text: 'queued', important: true });
    const second = repo.createTask(list.id, { text: 'second' });
    await queue.idle();
    expect(queue.isPaused).toBe(true);
    expect(auth.unauthorized).toBe(1);
    expect(repo.getSnapshot()).toMatchObject({ paused: true, pending: 2 });
    expect(fake.getTasksSnapshot(list.id)).toHaveLength(0);

    auth.token = fake.issueToken();
    queue.resume();
    await Promise.all([created, second]);
    const stored = fake
      .getTasksSnapshot(list.id)
      .map((t) => t.title)
      .toSorted();
    expect(stored).toEqual(['second', '⭐ queued']);
    expect(repo.getSnapshot()).toMatchObject({ paused: false, pending: 0 });
  });

  it('keeps an optimistic change visible while parked and applies it after reconnect', async () => {
    const { repo, fake, list, auth, queue } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    auth.token = 'expired';
    const pending = repo.setCompleted(list.id, task.id, true);
    await queue.idle();
    expect(repo.getTask(list.id, task.id)?.status).toBe('completed');
    auth.token = fake.issueToken();
    queue.resume();
    await pending;
    expect(fake.getTaskSnapshot(list.id, task.id)?.status).toBe('completed');
  });

  it('purge discards pending work and forgets all data', async () => {
    const { repo, fake, list, auth, queue } = setup();
    fake.addTask(list.id, { title: 'secret' });
    await repo.refreshAll();
    auth.token = 'expired';
    const pending = repo.createTask(list.id, { text: 'late' });
    const outcome = pending.catch((error: unknown) => error);
    await queue.idle();
    repo.purge();
    expect(await outcome).toBeInstanceOf(DiscardedError);
    expect(repo.getSnapshot()).toMatchObject({ tasks: [], lists: [], loaded: false, pending: 0 });
    expect(repo.getTask(list.id, 'any')).toBeUndefined();
    auth.token = fake.issueToken();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.getTasksSnapshot(list.id).map((t) => t.title)).toEqual(['secret']);
  });

  it('never applies a write that finishes after purge to the new account data', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    const gate = deferred();
    fake.beforeHandle = async (r) => {
      if (r.method === 'PATCH') await gate.promise;
    };
    const pending = repo.setNotes(list.id, task.id, 'late');
    const outcome = pending.catch((error: unknown) => error);
    await vi.waitFor(() => expect(fake.requests.some((r) => r.method === 'PATCH')).toBe(true));
    repo.purge();
    gate.release();
    expect(await outcome).toBeInstanceOf(DiscardedError);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(repo.getSnapshot().tasks).toEqual([]);
  });
});

const isListsGet = (r: { method: string; path: string }) =>
  r.method === 'GET' && r.path.endsWith('/users/@me/lists');

/** Holds the first request matching `match` until `release()` is called. */
function holdFirst(fake: FakeTasksServer, match: (r: { method: string; path: string }) => boolean) {
  const gate = deferred();
  let held = false;
  fake.beforeHandle = async (r) => {
    if (held || !match(r)) return;
    held = true;
    await gate.promise;
  };
  return gate.release;
}

describe('refresh races and failures', () => {
  it('discards a single-list reload that finishes, or fails, after purge', async () => {
    const { repo, fake, list } = setup();
    await repo.refreshAll();
    for (const failing of [false, true]) {
      const before = fake.requests.length;
      const release = holdFirst(fake, isTasksGet);
      if (failing) fake.fail({ match: isTasksGet, status: 400 });
      const reloading = repo.refreshList(list.id);
      await vi.waitFor(() => expect(fake.requests.length).toBeGreaterThan(before));
      repo.purge();
      release();
      expect(await reloading).toMatchObject({ ok: false, discarded: true });
      await repo.refreshAll();
    }
  });

  it('lets the newest single-list reload win over an older, slower one', async () => {
    const { fake, api, list, queue } = setup();
    const task = fake.addTask(list.id, { title: 'one' });
    const fetched = deferred();
    const first = deferred();
    let calls = 0;
    const slow = Object.assign(Object.create(api) as TasksApi, {
      listTasks: async (listId: string, signal?: AbortSignal) => {
        calls += 1;
        const result = await api.listTasks(listId, signal);
        if (calls === 1) {
          fetched.release();
          await first.promise;
        }
        return result;
      },
    });
    const repo = new TaskRepository(slow, queue);
    const older = repo.refreshList(list.id);
    await fetched.promise;
    fake.externalEdit(list.id, task.id, { title: 'two' });
    await repo.refreshList(list.id);
    first.release();
    await older;
    expect(titles(repo)).toEqual(['two']);
  });

  it('flags a list as failed when its reload fails and keeps the error while another list is failed', async () => {
    const { repo, fake, list } = setup();
    fake.addList('Second', { id: 'L2' });
    fake.fail({ match: (r) => isTasksGet(r) && r.path.includes('/L2/'), status: 400 });
    await repo.refreshAll();
    expect(repo.getSnapshot().listStatus).toEqual({ L1: 'loaded', L2: 'failed' });
    await repo.refreshList(list.id);
    expect(repo.getSnapshot()).toMatchObject({ sync: 'error', complete: false });
    fake.fail({ match: isTasksGet, status: 400 });
    expect(await repo.refreshList(list.id)).toMatchObject({ ok: false, failedLists: [list.id] });
    expect(repo.getSnapshot().listStatus[list.id]).toBe('failed');
  });

  it.each([
    ['the list of lists fails', true],
    ['the list of lists arrives', false],
  ])('discards a full refresh when the account changes while %s', async (_name, failing) => {
    const { repo, fake } = setup();
    const release = holdFirst(fake, isListsGet);
    if (failing) fake.fail({ match: isListsGet, status: 400 });
    const refreshing = repo.refreshAll();
    await vi.waitFor(() => expect(fake.requests.length).toBeGreaterThan(0));
    repo.purge();
    release();
    expect(await refreshing).toMatchObject({ ok: false, discarded: true });
    expect(repo.getSnapshot().loaded).toBe(false);
  });

  it('keeps a list deleted, and a list created, while a refresh was in flight', async () => {
    const { repo, fake } = setup();
    fake.addList('Doomed', { id: 'L2' });
    await repo.refreshAll();
    const release = holdFirst(fake, isTasksGet);
    const refreshing = repo.refreshAll();
    await vi.waitFor(() => expect(fake.requests.filter(isTasksGet).length).toBeGreaterThan(2));
    await repo.deleteList('L2');
    const fresh = await repo.createList('Fresh');
    release();
    await refreshing;
    const ids = repo.getSnapshot().lists.map((l) => l.id);
    expect(ids).toContain(fresh.id);
    expect(ids).not.toContain('L2');
    expect(repo.getSnapshot().listStatus[fresh.id]).toBe('loaded');
  });

  it('does not let a full refresh overwrite a list that was reloaded meanwhile', async () => {
    const { repo, fake, list } = setup();
    fake.addTask(list.id, { title: 'a' });
    const release = holdFirst(fake, isTasksGet);
    const refreshing = repo.refreshAll();
    await vi.waitFor(() => expect(fake.requests.filter(isTasksGet).length).toBe(1));
    await repo.refreshList(list.id);
    release();
    await refreshing;
    expect(titles(repo)).toEqual(['a']);
    expect(repo.getSnapshot()).toMatchObject({ complete: true, sync: 'idle' });
  });
});

describe('write failures and edge cases', () => {
  it('rethrows non-ambiguous list and task failures and records them as the sync error', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    fake.fail({ match: (r) => r.method === 'POST', status: 400 });
    await expect(repo.createList('Nope')).rejects.toBeInstanceOf(ApiError);
    fake.fail({ match: (r) => r.method === 'DELETE', status: 400 });
    await expect(repo.deleteList('L1')).rejects.toBeInstanceOf(ApiError);
    fake.fail({ match: (r) => r.method === 'DELETE', status: 400 });
    await expect(repo.deleteTask(list.id, task.id)).rejects.toBeInstanceOf(ApiError);
    expect(repo.getSnapshot().sync).toBe('error');
    expect(repo.getTask(list.id, task.id)).toBeDefined();
  });

  it('rejects starring when the server title would become too long', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    fake.externalEdit(list.id, task.id, { title: 'y'.repeat(1024) });
    await expect(repo.setStar(list.id, task.id, true)).rejects.toMatchObject({
      reason: 'too_long',
    });
  });

  it('works for lists that were never loaded', async () => {
    const { repo, fake, list } = setup();
    fake.addTask(list.id, { title: 'done', status: 'completed' });
    const created = await repo.createTask(list.id, { text: 'first' });
    expect(repo.getTask(list.id, created.id)).toBeDefined();
    repo.purge();
    await repo.clearCompleted(list.id);
    expect(repo.getSnapshot().tasks.map((t) => t.title)).toEqual(['done', 'first']);

    const other = setup();
    await other.repo.renameList('L1', 'Renamed');
    expect(other.repo.getSnapshot()).toMatchObject({
      listStatus: { L1: 'loading' },
      complete: false,
    });
  });

  it('treats a second delete of the same task as already done', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    await Promise.all([repo.deleteTask(list.id, task.id), repo.deleteTask(list.id, task.id)]);
    expect(repo.getSnapshot().tasks).toEqual([]);
  });

  it('reports a discard when the account changes while a structural reload is running', async () => {
    const { repo, fake, list } = setup();
    await repo.refreshAll();
    let held = 0;
    const gate = deferred();
    fake.beforeHandle = async (r) => {
      if (isTasksGet(r)) {
        held += 1;
        await gate.promise;
      }
    };
    const clearing = repo.clearCompleted(list.id);
    const outcome = clearing.catch((error: unknown) => error);
    await vi.waitFor(() => expect(held).toBe(1));
    repo.purge();
    gate.release();
    expect(await outcome).toBeInstanceOf(DiscardedError);
  });

  it('tolerates the list vanishing while a field write is in flight', async () => {
    for (const failing of [false, true]) {
      const { repo, fake, list } = setup();
      const task = fake.addTask(list.id, { title: 'x' });
      await repo.refreshAll();
      const release = holdFirst(fake, (r) => r.method === 'PATCH');
      if (failing) fake.fail({ match: (r) => r.method === 'PATCH', status: 400 });
      const writing = repo.setNotes(list.id, task.id, 'n').catch((error: unknown) => error);
      await vi.waitFor(() => expect(fake.requests.some((r) => r.method === 'PATCH')).toBe(true));
      fake.fail({ match: isTasksGet, status: 404 });
      await repo.refreshList(list.id);
      expect(repo.getSnapshot().lists).toEqual([]);
      release();
      const outcome = await writing;
      expect(isApiError(outcome)).toBe(failing);
      expect(repo.getTask(list.id, task.id)).toBeUndefined();
    }
  });

  it('does not undo a newer edit when an older write to the same field fails', async () => {
    const { repo, fake, list } = setup();
    const task = fake.addTask(list.id, { title: 'x' });
    await repo.refreshAll();
    const release = holdFirst(fake, (r) => r.method === 'PATCH');
    fake.fail({ match: (r) => r.method === 'PATCH', status: 400 });
    const first = repo.setNotes(list.id, task.id, 'first').catch((error: unknown) => error);
    await vi.waitFor(() => expect(fake.requests.some((r) => r.method === 'PATCH')).toBe(true));
    const second = repo.setNotes(list.id, task.id, 'second');
    release();
    expect(isApiError(await first)).toBe(true);
    await second;
    expect(repo.getTask(list.id, task.id)?.notes).toBe('second');
    expect(fake.getTaskSnapshot(list.id, task.id)?.notes).toBe('second');
  });
});
