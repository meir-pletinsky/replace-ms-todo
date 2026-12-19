import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { GOOGLE_SCOPES } from '../auth/google';
import { HINT_KEY, TOKEN_KEY, type StoredToken } from '../auth/sessionCache';
import { memoryCache } from '../test/memoryStorage';
import { renderApp } from '../test/renderApp';

const EMAIL = 'demo@example.test';
const OTHER = { sub: 'fake-user-2', email: 'other@example.test', name: 'Other User' };

const record = (overrides: Partial<StoredToken> = {}): StoredToken => ({
  accessToken: 'stored-token-1',
  expiresAt: Date.now() + 3_600_000,
  scope: GOOGLE_SCOPES,
  email: EMAIL,
  ...overrides,
});

const storedRecord = (storage: { data: Map<string, string> }): StoredToken =>
  JSON.parse(storage.data.get(TOKEN_KEY) ?? 'null') as StoredToken;

const continueButton = (): HTMLElement =>
  screen.getByRole('button', { name: /Continue as .*demo@example\.test/ });

describe('sign-in card without a remembered account', () => {
  it('offers only the plain sign-in button and keeps the storage empty', async () => {
    const { cache, session, local } = memoryCache();
    const harness = await renderApp({ signedOut: true, cache });
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Continue as/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use a different account' })).toBeNull();
    expect(session.data.size + local.data.size).toBe(0);
    expect(await axe(harness.container)).toHaveNoViolations();
  });

  it('remembers the account only after a successful sign-in', async () => {
    const { cache, session, local } = memoryCache();
    const harness = await renderApp({ signedOut: true, cache });
    harness.auth.failNextSignIn({ kind: 'denied' });
    await harness.user.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    await screen.findByText(/Access was not granted/);
    expect(session.data.size + local.data.size).toBe(0);

    await harness.user.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    await screen.findByRole('navigation');
    expect(local.data.get(HINT_KEY)).toBe(EMAIL);
    expect(storedRecord(session)).toMatchObject({ email: EMAIL, scope: GOOGLE_SCOPES });
    expect([...session.data.keys(), ...local.data.keys()].sort()).toEqual([HINT_KEY, TOKEN_KEY]);
  });
});

describe('sign-in card with a remembered account', () => {
  it('offers Continue as the account and a way to pick another, and signs in with one click', async () => {
    const { cache, session, local } = memoryCache();
    cache.writeHint(EMAIL);
    const harness = await renderApp({ signedOut: true, cache });

    expect(continueButton()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Use a different account' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).not.toBeInTheDocument();
    expect(await axe(harness.container)).toHaveNoViolations();
    expect(session.data.size).toBe(0);

    await harness.user.click(continueButton());
    expect(await screen.findByText('Buy groceries')).toBeInTheDocument();
    expect(harness.auth.signInCalls).toBe(1);
    expect(local.data.get(HINT_KEY)).toBe(EMAIL);
    expect(storedRecord(session).email).toBe(EMAIL);
  });

  it('shows the same card in Hebrew with the address kept left-to-right', async () => {
    const { cache } = memoryCache();
    cache.writeHint(EMAIL);
    await renderApp({ signedOut: true, cache, language: 'he' });
    const button = screen.getByRole('button', { name: /המשך בתור/ });
    expect(button.textContent).toContain(`\u2066${EMAIL}\u2069`);
  });

  it('forgets the account when the owner picks a different one, even if that is cancelled', async () => {
    const { cache, session, local } = memoryCache();
    cache.writeHint(EMAIL);
    const harness = await renderApp({ signedOut: true, cache });
    harness.auth.failNextSignIn({ kind: 'popup_closed' });
    await harness.user.click(screen.getByRole('button', { name: 'Use a different account' }));

    expect(
      await screen.findByText('The sign-in window was closed before it finished.'),
    ).toBeInTheDocument();
    expect(local.data.size + session.data.size).toBe(0);
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue as/ })).not.toBeInTheDocument();
  });

  it('replaces the remembered account with the one chosen', async () => {
    const { cache, session, local } = memoryCache();
    cache.writeHint(EMAIL);
    const harness = await renderApp({ signedOut: true, cache });
    harness.auth.setNextUser(OTHER);
    await harness.user.click(screen.getByRole('button', { name: 'Use a different account' }));

    await screen.findByRole('navigation');
    expect(local.data.get(HINT_KEY)).toBe(OTHER.email);
    expect(storedRecord(session).email).toBe(OTHER.email);
  });
});

describe('page load with a cached Google session', () => {
  it('restores it without any sign-in screen or prompt', async () => {
    const { cache, session, local } = memoryCache();
    cache.writeToken(record());
    cache.writeHint(EMAIL);
    const harness = await renderApp({ signedOut: true, cache });

    expect(await screen.findByText('Buy groceries')).toBeInTheDocument();
    expect(harness.auth.signInCalls).toBe(0);
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).toBeNull();
    expect(screen.getByText('Signed in as Demo User')).toBeInTheDocument();
    expect(session.data.has(TOKEN_KEY) && local.data.has(HINT_KEY)).toBe(true);
  });

  it.each([
    ['an expired token', record({ expiresAt: Date.now() - 1000 })],
    ['a token with under five minutes left', record({ expiresAt: Date.now() + 4 * 60_000 })],
    ['a token without the Tasks scope', record({ scope: 'openid email' })],
  ])('does not restore %s but still offers Continue as', async (_name, stored) => {
    const { cache } = memoryCache();
    cache.writeToken(stored);
    cache.writeHint(EMAIL);
    const harness = await renderApp({ signedOut: true, cache });

    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(continueButton()).toBeInTheDocument();
    expect(harness.auth.signInCalls).toBe(0);
  });

  it('ignores a malformed token record', async () => {
    const { cache, session } = memoryCache();
    session.setItem(TOKEN_KEY, '{"accessToken": 5}');
    await renderApp({ signedOut: true, cache });
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
  });
});

describe('sign out', () => {
  it('removes both stored items and returns to the plain sign-in card', async () => {
    const { cache, session, local } = memoryCache();
    cache.writeToken(record());
    cache.writeHint(EMAIL);
    const harness = await renderApp({ signedOut: true, cache });
    await screen.findByText('Buy groceries');

    await harness.user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue as/ })).not.toBeInTheDocument();
    expect(session.data.size).toBe(0);
    expect(local.data.size).toBe(0);
    expect(harness.services.repo.getSnapshot().tasks).toHaveLength(0);
  });

  it('keeps the remembered account when the session merely expires', async () => {
    const { cache, session, local } = memoryCache();
    cache.writeToken(record());
    cache.writeHint(EMAIL);
    const harness = await renderApp({ signedOut: true, cache });
    await screen.findByText('Buy groceries');

    harness.auth.markExpired();
    expect(await screen.findByText(/Session expired/)).toBeInTheDocument();
    expect(session.data.has(TOKEN_KEY)).toBe(false);
    expect(local.data.get(HINT_KEY)).toBe(EMAIL);
  });
});

describe('About dialog', () => {
  it('explains the single exception to "nothing is stored"', async () => {
    const { cache } = memoryCache();
    const harness = await renderApp({ signedOut: true, cache });
    await harness.user.click(screen.getByRole('button', { name: 'About and limitations' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/The one exception is signing in to Google/)).toBeVisible();
    expect(within(dialog).getByText(/Tasks and Microsoft sign-in are never stored/)).toBeVisible();
  });
});
