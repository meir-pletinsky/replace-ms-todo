import { HttpClient } from './api/http';
import { TasksClient } from './api/tasksClient';
import { GoogleAuthController } from './auth/google';
import type { AuthController } from './auth/types';
import type { AppConfig } from './config';
import { AutoRefresh } from './data/autoRefresh';
import { MutationQueue } from './data/mutationQueue';
import { TaskRepository } from './data/repository';
import { DataSession } from './data/session';

export interface Services {
  config: AppConfig;
  auth: AuthController;
  http: HttpClient;
  queue: MutationQueue;
  repo: TaskRepository;
  session: DataSession;
  autoRefresh: AutoRefresh;
}

export interface ServiceOverrides {
  /** Fake mode and tests inject their own auth and fetch; production uses Google and `fetch`. */
  auth?: AuthController;
  fetchImpl?: typeof fetch;
}

/** Composition root: wires auth, HTTP, repository, session coordinator and auto refresh. */
export function createServices(config: AppConfig, overrides: ServiceOverrides = {}): Services {
  const auth =
    overrides.auth ??
    new GoogleAuthController({
      clientId: config.googleClientId,
      ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
    });
  const http = new HttpClient({
    getToken: () => auth.getAccessToken(),
    // Ignore a 401 for a token that has already been replaced by a reconnect.
    onUnauthorized: (token) => {
      if (token === undefined || token === auth.getAccessToken()) auth.markExpired();
    },
    ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
  });
  const queue = new MutationQueue();
  const repo = new TaskRepository(new TasksClient(http), queue);
  const session = new DataSession(auth, repo, queue);
  const autoRefresh = new AutoRefresh(auth, repo);
  return { config, auth, http, queue, repo, session, autoRefresh };
}
