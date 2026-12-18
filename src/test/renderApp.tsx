import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished } from 'vitest';
import { readConfig } from '../config';
import { createFakeEnvironment, type FakeEnvironment } from '../fake';
import type { LanguageCode } from '../i18n';
import { createServices, type Services } from '../services';
import { App } from '../ui/App';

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
}

export interface RenderAppOptions {
  /** Called after the sample data is seeded and before the app starts, to add test-specific data. */
  prepare?: (fake: FakeEnvironment) => void;
  language?: LanguageCode;
  /** Stay on the sign-in screen instead of signing in. */
  signedOut?: boolean;
  /** Wait only until every list has settled, even if some failed to load. */
  allowFailedLists?: boolean;
}

/** Renders the real app against the in-memory fake backend; no OAuth or network is involved. */
export async function renderApp(options: RenderAppOptions = {}): Promise<AppHarness> {
  const fake = createFakeEnvironment();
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
  });
  const stopSession = services.session.start();
  const stopRefresh = services.autoRefresh.start();
  onTestFinished(() => {
    stopRefresh();
    stopSession();
  });

  const user = userEvent.setup();
  const { container } = render(
    <App
      services={services}
      {...(options.language ? { initialLanguage: options.language } : {})}
    />,
  );
  const harness: AppHarness = { ...fake, services, user, requests, container };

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
