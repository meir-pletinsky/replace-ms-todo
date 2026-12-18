import { describe, expect, it } from 'vitest';
import { PAGE_SIZE } from './tasksClient';
import { createApiHarness } from '../test/harness';
import { http as mswHttp, HttpResponse, mswServer } from '../test/msw';
import { dueFromYmd } from '../domain/dates';

describe('TasksClient lists', () => {
  it('follows nextPageToken until every task list is loaded', async () => {
    const { api, fake } = createApiHarness();
    for (let i = 0; i < 130; i += 1) fake.addList(`List ${i}`);
    const lists = await api.listTaskLists();
    expect(lists).toHaveLength(131);
    const pages = fake.requests.filter((r) => r.path === '/users/@me/lists');
    expect(pages).toHaveLength(2);
    expect(pages[0]?.query['maxResults']).toBe(String(PAGE_SIZE));
    expect(pages[1]?.query['pageToken']).toBe('p100');
  });

  it('creates, renames and deletes lists', async () => {
    const { api, fake } = createApiHarness();
    const created = await api.createTaskList('Groceries');
    expect(created.title).toBe('Groceries');
    const renamed = await api.renameTaskList(created.id, 'Shopping');
    expect(renamed.title).toBe('Shopping');
    await api.deleteTaskList(created.id);
    expect(fake.getListsSnapshot().map((l) => l.title)).toEqual(['Tasks']);
  });

  it('fills in missing titles', async () => {
    const { api } = createApiHarness();
    mswServer.use(
      mswHttp.get('https://tasks.googleapis.com/tasks/v1/users/@me/lists', () =>
        HttpResponse.json({ items: [{ id: 'x' }] }),
      ),
    );
    expect(await api.listTaskLists()).toEqual([{ id: 'x', title: '' }]);
  });

  it('percent-encodes identifiers in URLs', async () => {
    const { api, fake } = createApiHarness();
    const odd = fake.addList('Odd', { id: 'a b/c' });
    await api.renameTaskList(odd.id, 'Still odd');
    expect(fake.requests.at(-1)?.path).toBe('/users/@me/lists/a%20b%2Fc');
    expect(fake.getListsSnapshot().find((l) => l.id === odd.id)?.title).toBe('Still odd');
  });
});

describe('TasksClient listing tasks (test 10, paging)', () => {
  it('asks for completed and hidden tasks, never deleted or assigned ones', async () => {
    const { api, fake, list } = createApiHarness();
    await api.listTasks(list.id);
    expect(fake.requests.at(-1)?.query).toMatchObject({
      showCompleted: 'true',
      showHidden: 'true',
      showDeleted: 'false',
      showAssigned: 'false',
      maxResults: '100',
    });
  });

  it('returns hidden completed tasks and every page of a large list', async () => {
    const { api, fake, list } = createApiHarness();
    for (let i = 0; i < 230; i += 1) fake.addTask(list.id, { title: `Task ${i}` });
    fake.addTask(list.id, { id: 'hid', title: 'Hidden', status: 'completed', hidden: true });
    const tasks = await api.listTasks(list.id);
    expect(tasks).toHaveLength(231);
    expect(tasks.some((t) => t.id === 'hid' && t.hidden)).toBe(true);
    expect(fake.requests.filter((r) => r.path.endsWith('/tasks'))).toHaveLength(3);
  });

  it('normalises sparse tasks returned by the API', async () => {
    const { api, list } = createApiHarness();
    mswServer.use(
      mswHttp.get('https://tasks.googleapis.com/tasks/v1/lists/:id/tasks', () =>
        HttpResponse.json({ items: [{ id: 't', status: 'weird' }], nextPageToken: '' }),
      ),
    );
    expect(await api.listTasks(list.id)).toEqual([
      { id: 't', title: '', status: 'needsAction', position: '' },
    ]);
  });

  it('propagates a failure instead of returning a partial list', async () => {
    const { api, fake, list } = createApiHarness({ maxRetries: 0 });
    for (let i = 0; i < 150; i += 1) fake.addTask(list.id, { title: `T${i}` });
    fake.fail({ match: (r) => r.query['pageToken'] === 'p100', status: 500 });
    await expect(api.listTasks(list.id)).rejects.toMatchObject({ kind: 'server' });
  });

  it('surfaces a missing list as not found', async () => {
    const { api } = createApiHarness();
    await expect(api.listTasks('gone')).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('TasksClient writes', () => {
  it('inserts at the top by default and after `previous` / under `parent` when asked', async () => {
    const { api, fake, list } = createApiHarness();
    const first = await api.insertTask(list.id, { title: 'first' });
    const second = await api.insertTask(list.id, { title: 'second' }, { previous: first.id });
    const child = await api.insertTask(list.id, { title: 'child' }, { parent: first.id });
    const top = await api.insertTask(list.id, { title: 'top' });
    const byPosition = (await api.listTasks(list.id))
      .filter((t) => t.parent === undefined)
      .sort((a, b) => a.position.localeCompare(b.position))
      .map((t) => t.id);
    expect(byPosition).toEqual([top.id, first.id, second.id]);
    expect(child.parent).toBe(first.id);
    const post = fake.requests.find((r) => r.method === 'POST' && r.query['parent']);
    expect(post?.body).toEqual({ title: 'child' });
  });

  it('sends only the supplied creation fields', async () => {
    const { api, fake, list } = createApiHarness();
    const due = dueFromYmd('2026-12-24');
    await api.insertTask(list.id, { title: '⭐ x', notes: 'n', due });
    expect(fake.requests.at(-1)?.body).toEqual({ title: '⭐ x', notes: 'n', due });
    expect(fake.getTasksSnapshot(list.id)[0]?.due).toBe('2026-12-24T00:00:00.000Z');
  });

  it('PATCH carries only the changed field and supports null clears (test 11, 12)', async () => {
    const { api, fake, list } = createApiHarness();
    const task = fake.addTask(list.id, {
      title: 'a',
      notes: 'keep?',
      due: '2026-12-24T00:00:00.000Z',
    });

    await api.patchTask(list.id, task.id, { title: 'b' });
    expect(fake.requests.at(-1)?.body).toEqual({ title: 'b' });

    await api.patchTask(list.id, task.id, { status: 'completed' });
    expect(fake.getTaskSnapshot(list.id, task.id)?.status).toBe('completed');
    expect(fake.getTaskSnapshot(list.id, task.id)?.completed).toBeTruthy();

    await api.patchTask(list.id, task.id, { status: 'needsAction', completed: null });
    const reopened = fake.getTaskSnapshot(list.id, task.id);
    expect(reopened?.status).toBe('needsAction');
    expect(reopened?.completed).toBeUndefined();

    await api.patchTask(list.id, task.id, { due: null });
    expect(fake.getTaskSnapshot(list.id, task.id)?.due).toBeUndefined();
    await api.patchTask(list.id, task.id, { notes: null });
    expect(fake.getTaskSnapshot(list.id, task.id)?.notes).toBeUndefined();
    expect(fake.getTaskSnapshot(list.id, task.id)?.title).toBe('b');

    for (const request of fake.requests.filter((r) => r.method === 'PATCH')) {
      const keys = Object.keys((request.body ?? {}) as object);
      expect(keys).not.toContain('position');
      expect(keys).not.toContain('parent');
      expect(keys).not.toContain('deadline');
    }
  });

  it('deletes a task together with its subtasks', async () => {
    const { api, fake, list } = createApiHarness();
    const parent = fake.addTask(list.id, { title: 'p' });
    fake.addTask(list.id, { title: 'c', parent: parent.id });
    await api.deleteTask(list.id, parent.id);
    expect(fake.getTasksSnapshot(list.id)).toHaveLength(0);
    await expect(api.deleteTask(list.id, parent.id)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('reads a single task fresh', async () => {
    const { api, fake, list } = createApiHarness();
    const task = fake.addTask(list.id, { title: 'before' });
    fake.externalEdit(list.id, task.id, { title: 'after' });
    expect((await api.getTask(list.id, task.id)).title).toBe('after');
  });

  it('clears completed tasks, which then only show as hidden', async () => {
    const { api, fake, list } = createApiHarness();
    fake.addTask(list.id, { id: 'done', title: 'done', status: 'completed' });
    fake.addTask(list.id, { id: 'open', title: 'open' });
    await api.clearCompleted(list.id);
    const tasks = await api.listTasks(list.id);
    expect(tasks.find((t) => t.id === 'done')?.hidden).toBe(true);
    expect(tasks.find((t) => t.id === 'open')?.hidden).toBeUndefined();
  });
});

describe('TasksClient moves (spec §6)', () => {
  it('reorders with `previous`, nests with `parent` and un-nests', async () => {
    const { api, fake, list } = createApiHarness();
    const a = fake.addTask(list.id, { title: 'a' });
    const b = fake.addTask(list.id, { title: 'b' }, a.id);
    const c = fake.addTask(list.id, { title: 'c' }, b.id);
    await api.moveTask(list.id, c.id, {});
    await api.moveTask(list.id, a.id, { previous: c.id });
    const order = (await api.listTasks(list.id))
      .sort((x, y) => x.position.localeCompare(y.position))
      .map((t) => t.id);
    expect(order).toEqual([c.id, a.id, b.id]);

    const nested = await api.moveTask(list.id, b.id, { parent: a.id });
    expect(nested.parent).toBe(a.id);
    const flat = await api.moveTask(list.id, b.id, { previous: a.id });
    expect(flat.parent).toBeUndefined();
  });

  it('moves a task with its subtasks to another list', async () => {
    const { api, fake, list } = createApiHarness();
    const target = fake.addList('Target', { id: 'L2' });
    const parent = fake.addTask(list.id, { title: 'p' });
    fake.addTask(list.id, { title: 'c', parent: parent.id });
    await api.moveTask(list.id, parent.id, { destinationTasklist: target.id });
    expect(fake.getTasksSnapshot(list.id)).toHaveLength(0);
    expect(fake.getTasksSnapshot(target.id)).toHaveLength(2);
  });

  it('reports restrictions as bad requests', async () => {
    const { api, fake, list } = createApiHarness();
    const a = fake.addTask(list.id, { title: 'a' });
    const child = fake.addTask(list.id, { title: 'child', parent: a.id });
    const b = fake.addTask(list.id, { title: 'b' });
    await expect(api.moveTask(list.id, b.id, { parent: child.id })).rejects.toMatchObject({
      kind: 'bad_request',
    });
    await expect(api.moveTask(list.id, b.id, { parent: 'missing' })).rejects.toMatchObject({
      kind: 'bad_request',
    });
    await expect(api.moveTask(list.id, 'missing', {})).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('retries a move after a transient failure (moves are idempotent)', async () => {
    const { api, fake, list } = createApiHarness();
    const a = fake.addTask(list.id, { title: 'a' });
    const b = fake.addTask(list.id, { title: 'b' }, a.id);
    fake.fail({ match: (r) => r.path.endsWith('/move'), status: 503 });
    await api.moveTask(list.id, a.id, { previous: b.id });
    expect(fake.requests.filter((r) => r.path.endsWith('/move'))).toHaveLength(2);
  });
});
