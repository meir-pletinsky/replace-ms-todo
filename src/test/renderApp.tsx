import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished } from 'vitest';
import type { SessionCache } from '../auth/sessionCache';
import { readConfig } from '../config';
import {
  createFakeEnvironment,
  FakeMicrosoftAuth,
  type FakeEnvironment,
  type FakeTasksServer,
} from '../fake';
import type { MicrosoftAuth } from '../import/microsoftAuth';
import type { LanguageCode } from '../i18n';
import { createServices, type Services } from '../services';
import { App } from '../ui/App';
import { setMicrosoftAllowed } from './guards';
import { routeToFakeGraph } from './msw';

export interface RecordedRequest {
  method: string;
  url: string;
  body: string | undefined;
}

export interface AppHarness extends FakeEnvironment {
  services: Services;
  user: ReturnType<typeof userEvent.setup>;
  requests: RecordedRequest[];
  container: HTMLElement;
  /** Tears the page down the way closing or reloading the tab does: nothing is kept. */
  unmount: () => void;
}

export interface RenderAppOptions {
  /** Called after the sample data is seeded and before the app starts, to add test-specific data. */
  prepare?: (fake: FakeEnvironment) => void;
  /** Reuses the Google data of an earlier page load, as a reload does; nothing is seeded. */
  server?: FakeTasksServer;
  language?: LanguageCode;
  /** Stay on the sign-in screen instead of signing in. */
  signedOut?: boolean;
  /** Wait only until every list has settled, even if some failed to load. */
  allowFailedLists?: boolean;
  /** Simulates a build without a Microsoft client ID. */
  microsoftConfigured?: boolean;
  /** The Google sign-in cache; tests run without one (nothing remembered) unless they pass it. */
  cache?: SessionCache;
}

/**
 * The fake Microsoft sign-in, except that starting sign-in opens the network guard to Microsoft
 * hosts (spec §9.2). Graph requests then travel through the real `fetch` and MSW, so the guard
 * fails any test in which the app contacted Microsoft earlier than that.
 */
function microsoftForTests(fake: FakeEnvironment, configured: boolean): MicrosoftAuth {
  routeToFakeGraph(fake.graph);
  const base = configured ? fake.microsoft : new FakeMicrosoftAuth(fake.graph, false);
  return {
    configured: base.configured,
    createSession: () => {
      const session = base.createSession();
      return {
        prepare: () => session.prepare(),
        signIn: () => {
          setMicrosoftAllowed(true);
          return session.signIn();
        },
        getAccessToken: () => session.getAccessToken(),
        dispose: () => session.dispose(),
      };
    },
  };
}

/** Renders the real app against the in-memory fake backend; no OAuth or network is involved. */
export async function renderApp(options: RenderAppOptions = {}): Promise<AppHarness> {
  const fake = createFakeEnvironment({
    ...(options.server ? { server: options.server } : {}),
    ...(options.cache ? { cache: options.cache } : {}),
  });
  options.prepare?.(fake);

  const requests: RecordedRequest[] = [];
  const recordingFetch: typeof fetch = (input, init) => {
    const request = input instanceof Request ? input : undefined;
    requests.push({
      method: (init?.method ?? request?.method ?? 'GET').toUpperCase(),
      url: request ? request.url : String(input),
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    return fake.fetch(input, init);
  };

  const services = createServices(readConfig({}, true), {
    auth: fake.auth,
    fetchImpl: recordingFetch,
    microsoft: microsoftForTests(fake, options.microsoftConfigured ?? true),
  });
  const stopSession = services.session.start();
  const stopRefresh = services.autoRefresh.start();
  onTestFinished(() => {
    stopRefresh();
    stopSession();
  });
  // Like main.tsx: a page load restores the cached session before anything is drawn.
  if (options.cache) services.auth.prepare();

  const user = userEvent.setup();
  const { container, unmount: unmountTree } = render(
    <App
      services={services}
      {...(options.language ? { initialLanguage: options.language } : {})}
    />,
  );
  const unmount = (): void => {
    stopRefresh();
    stopSession();
    unmountTree();
  };
  const harness: AppHarness = { ...fake, services, user, requests, container, unmount };

  if (!options.signedOut) {
    await act(() => fake.auth.signIn());
    await screen.findByRole('navigation');
    await waitFor(() => {
      const snapshot = services.repo.getSnapshot();
      const settled =
        snapshot.loaded &&
        Object.values(snapshot.listStatus).every((status) => status !== 'loading');
      expect(options.allowFailedLists ? settled : snapshot.complete).toBe(true);
    });
  }
  return harness;
}
