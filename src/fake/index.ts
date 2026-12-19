import type { SessionCache } from '../auth/sessionCache';
import { dueFromYmd, todayYmd } from '../domain/dates';
import { FakeAuthController } from './fakeAuth';
import { createFakeFetch } from './fakeFetch';
import { FakeGraphServer } from './fakeGraph';
import { FakeMicrosoftAuth } from './fakeMicrosoft';
import { FakeTasksServer } from './fakeTasksServer';

function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/** Sample data for the fake-mode demo and the Playwright smoke suite. */
export function seedSampleData(server: FakeTasksServer, now: Date = new Date()): void {
  const today = todayYmd(now);
  const due = (offset: number) => dueFromYmd(addDays(today, offset));

  const add = (
    listId: string,
    ordered: { title: string; parent?: string; [key: string]: unknown }[],
  ) => {
    const last = new Map<string, string>();
    const ids: string[] = [];
    for (const item of ordered) {
      const key = item.parent ?? '';
      const created = server.addTask(listId, item as never, last.get(key));
      last.set(key, created.id);
      ids.push(created.id);
    }
    return ids;
  };

  const main = server.addList('My Tasks', { id: 'list-main', isDefault: true });
  const [review] = add(main.id, [
    {
      id: 'review',
      title: '⭐ Plan the quarterly review',
      notes: 'Draft the agenda and share it with the team.',
      due: due(0),
    },
  ]);
  add(main.id, [
    { title: 'Collect the numbers', parent: review as string },
    {
      title: 'Write the summary',
      parent: review as string,
      status: 'completed',
      completed: now.toISOString(),
    },
    { title: 'Buy groceries', due: due(1), notes: 'Milk, eggs, bread' },
    { title: 'Call the dentist', due: due(-3) },
    {
      title: '⭐ Renew passport',
      due: due(10),
      deadline: { date: { year: 2027, month: 1, day: 20 } },
    },
    { title: 'Read a book' },
    {
      title: 'Send invoice',
      status: 'completed',
      completed: now.toISOString(),
      hidden: true,
    },
  ]);

  const home = server.addList('Home', { id: 'list-home' });
  add(home.id, [{ title: 'Fix the leaking tap', due: due(2) }, { title: '⭐ Water the plants' }]);

  const work = server.addList('עבודה', { id: 'list-work' });
  add(work.id, [
    { title: '⭐ לקבוע פגישה עם הצוות', due: due(1) },
    { title: 'לכתוב דוח שבועי', notes: 'להגיש עד סוף השבוע' },
  ]);

  const projects = server.addList('Проекты', { id: 'list-projects' });
  add(projects.id, [
    { title: '⭐ Подготовить презентацию', due: due(4) },
    { title: 'Отправить отчёт', due: due(-1) },
  ]);
}

export interface FakeEnvironment {
  server: FakeTasksServer;
  auth: FakeAuthController;
  fetch: typeof fetch;
  graph: FakeGraphServer;
  microsoft: FakeMicrosoftAuth;
}

export function createFakeEnvironment(
  options: { seed?: boolean; server?: FakeTasksServer; cache?: SessionCache } = {},
): FakeEnvironment {
  const server = options.server ?? new FakeTasksServer();
  if (!options.server && (options.seed ?? true)) seedSampleData(server);
  const graph = new FakeGraphServer();
  return {
    server,
    auth: new FakeAuthController(server, options.cache),
    fetch: createFakeFetch(server),
    graph,
    microsoft: new FakeMicrosoftAuth(graph),
  };
}

export { FakeAuthController, FakeGraphServer, FakeMicrosoftAuth, FakeTasksServer, createFakeFetch };
export { FAKE_BACKEND_SENTINEL } from './fakeTasksServer';
