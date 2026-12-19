import { HttpClient } from './api/http';
import { TasksClient } from './api/tasksClient';
import { GoogleAuthController } from './auth/google';
import { SessionCache } from './auth/sessionCache';
import type { AuthController } from './auth/types';
import type { AppConfig } from './config';
import { AutoRefresh } from './data/autoRefresh';
import { MutationQueue } from './data/mutationQueue';
import { TaskRepository } from './data/repository';
import { DataSession } from './data/session';
import { MsalMicrosoftAuth, type MicrosoftAuth } from './import/microsoftAuth';

export interface Services {
  config: AppConfig;
  auth: AuthController;
  http: HttpClient;
  queue: MutationQueue;
  repo: TaskRepository;
  session: DataSession;
  autoRefresh: AutoRefresh;
  /** One-off Microsoft sign-in used only by the Microsoft To Do import. */
  microsoft: MicrosoftAuth;
  /** `fetch` used for Microsoft Graph requests. */
  graphFetch: typeof fetch;
}

export interface ServiceOverrides {
  /** Fake mode and tests inject their own auth and fetch; production uses Google and `fetch`. */
  auth?: AuthController;
  fetchImpl?: typeof fetch;
  microsoft?: MicrosoftAuth;
  graphFetch?: typeof fetch;
}

/** Composition root: wires auth, HTTP, repository, session coordinator and auto refresh. */
export function createServices(config: AppConfig, overrides: ServiceOverrides = {}): Services {
  const auth =
    overrides.auth ??
    new GoogleAuthController({
      clientId: config.googleClientId,
      cache: new SessionCache(),
      ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
    });
  const http = new HttpClient({
    getToken: () => auth.getAccessToken(),
    // Ignore a 401 for a token that has already been replaced by a reconnect.
    onUnauthorized: (token) => {
      if (token === undefined || token === auth.getAccessToken()) auth.markExpired();
    },
    onAuthorized: (token) => {
      if (token === auth.getAccessToken()) auth.markVerified();
    },
    ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
  });
  const queue = new MutationQueue();
  const repo = new TaskRepository(new TasksClient(http), queue);
  const session = new DataSession(auth, repo, queue);
  const autoRefresh = new AutoRefresh(auth, repo);
  const microsoft = overrides.microsoft ?? new MsalMicrosoftAuth(config.microsoftClientId);
  const graphFetch = overrides.graphFetch ?? ((input, init) => fetch(input, init));
  return { config, auth, http, queue, repo, session, autoRefresh, microsoft, graphFetch };
}
