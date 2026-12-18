import { HttpClient } from '../api/http';
import { TasksClient } from '../api/tasksClient';
import { FakeTasksServer } from '../fake/fakeTasksServer';
import { routeToFakeGoogle } from './msw';

export interface HarnessOptions {
  maxRetries?: number;
  timeoutMs?: number;
  maxConcurrent?: number;
}

/** MSW-backed fake Google Tasks API with an HttpClient and TasksClient wired to it. */
export function createApiHarness(options: HarnessOptions = {}) {
  const fake = new FakeTasksServer();
  routeToFakeGoogle(fake);
  const auth: { token: string | undefined; unauthorized: number } = {
    token: fake.issueToken(),
    unauthorized: 0,
  };
  const delays: number[] = [];
  const http = new HttpClient({
    getToken: () => auth.token,
    onUnauthorized: () => {
      auth.unauthorized += 1;
    },
    sleep: (ms) => {
      delays.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
    ...options,
  });
  const api = new TasksClient(http);
  const list = fake.addList('Tasks', { id: 'L1', isDefault: true });
  return { fake, http, api, auth, delays, list };
}
