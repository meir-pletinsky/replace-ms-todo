import { describe, expect, it } from 'vitest';
import { FakeGraphServer } from '../fake/fakeGraph';
import { GraphClient, isGraphError } from './graphClient';
import { readMicrosoftLists } from './graphReader';
import type { GraphListWithTasks } from './graphTypes';

const data = (...names: (string | undefined)[]): GraphListWithTasks[] =>
  names.map((displayName, index) => ({
    list: { id: `L${index}`, ...(displayName === undefined ? {} : { displayName }) },
    tasks: [{ id: `T${index}`, title: `Task ${index}` }],
  }));

function setup(lists: GraphListWithTasks[]) {
  const server = new FakeGraphServer(lists);
  const token = server.issueToken();
  const client = new GraphClient({ getToken: () => token, fetchImpl: server.fetch });
  return { server, client };
}

const failList = (server: FakeGraphServer, id: string, status: number) =>
  server.fail({
    match: (url) => url.pathname.includes(`/lists/${id}/tasks`),
    status,
    times: 100,
  });

describe('readMicrosoftLists', () => {
  it('reads every list with its tasks and reports progress', async () => {
    const { client } = setup(data('A', 'B'));
    const progress: [number, number][] = [];

    const result = await readMicrosoftLists(client, undefined, (done, total) =>
      progress.push([done, total]),
    );

    expect(result.data.map((entry) => entry.list.displayName)).toEqual(['A', 'B']);
    expect(result.data[1]?.tasks[0]?.title).toBe('Task 1');
    expect(result.unreadable).toEqual([]);
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });

  it('records a list Microsoft refuses to return and still reads the others', async () => {
    const { server, client } = setup(data('A', 'Shared', undefined, 'D'));
    failList(server, 'L1', 403);
    failList(server, 'L2', 404);

    const result = await readMicrosoftLists(client);

    expect(result.data.map((entry) => entry.list.displayName)).toEqual(['A', 'D']);
    expect(result.unreadable).toEqual([
      { kind: 'list_unreadable', list: 'Shared', detail: 'forbidden (403)' },
      { kind: 'list_unreadable', list: '(untitled)', detail: 'not_found (404)' },
    ]);
  });

  it('fails with the real error when no list can be read at all', async () => {
    const { server, client } = setup(data('A', 'B'));
    failList(server, 'L0', 403);
    failList(server, 'L1', 403);

    const error = await readMicrosoftLists(client).catch((failure: unknown) => failure);

    expect(isGraphError(error) && error.kind).toBe('forbidden');
  });

  it('does not hide a failure that affects every list', async () => {
    const { server, client } = setup(data('A', 'B'));
    failList(server, 'L1', 401);

    const error = await readMicrosoftLists(client).catch((failure: unknown) => failure);

    expect(isGraphError(error) && error.kind).toBe('auth');
  });

  it('returns nothing, without an error, for an account with no lists', async () => {
    const { client } = setup([]);
    expect(await readMicrosoftLists(client)).toEqual({ data: [], unreadable: [] });
  });
});
