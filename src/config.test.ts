import { describe, expect, it } from 'vitest';
import { readConfig } from './config';
import { createServices } from './services';

describe('readConfig', () => {
  it('treats missing, empty and blank client IDs as not configured', () => {
    expect(readConfig({}, false)).toEqual({
      googleClientId: undefined,
      microsoftClientId: undefined,
      fake: false,
    });
    expect(readConfig({ VITE_GOOGLE_CLIENT_ID: '  ', VITE_MS_CLIENT_ID: '' }, false)).toMatchObject(
      {
        googleClientId: undefined,
        microsoftClientId: undefined,
      },
    );
  });

  it('trims configured IDs and passes the fake flag through', () => {
    expect(
      readConfig({ VITE_GOOGLE_CLIENT_ID: ' g.apps ', VITE_MS_CLIENT_ID: 'ms-id' }, true),
    ).toEqual({ googleClientId: 'g.apps', microsoftClientId: 'ms-id', fake: true });
  });
});

describe('createServices', () => {
  it('without a Google client ID sign-in reports "not configured" and never loads a script', async () => {
    const services = createServices({
      googleClientId: undefined,
      microsoftClientId: undefined,
      fake: false,
    });
    expect(services.auth.configured).toBe(false);
    services.auth.prepare();
    await services.auth.signIn();
    expect(services.auth.getState()).toEqual({
      status: 'signed-out',
      error: { kind: 'not_configured' },
    });
    expect(document.querySelector('script[src*="accounts.google.com"]')).toBeNull();
  });

  it('builds a Google adapter when a client ID is present', () => {
    const services = createServices({
      googleClientId: 'abc.apps.googleusercontent.com',
      microsoftClientId: undefined,
      fake: false,
    });
    expect(services.auth.configured).toBe(true);
  });
});
