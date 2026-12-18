import { describe, expect, it, vi } from 'vitest';
import { MsalMicrosoftAuth } from './microsoftAuth';

vi.mock('@azure/msal-browser', () => {
  throw new Error('chunk failed to load');
});

describe('MsalMicrosoftAuth when the sign-in code cannot be loaded', () => {
  it('reports load_failed and lets the user retry', async () => {
    const session = new MsalMicrosoftAuth('client').createSession();
    session.prepare();
    await expect(session.signIn()).rejects.toMatchObject({ kind: 'load_failed' });
    await expect(session.signIn()).rejects.toMatchObject({ kind: 'load_failed' });
    session.dispose();
  });
});
