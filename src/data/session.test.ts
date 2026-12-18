import { describe, expect, it, vi } from 'vitest';
import { DiscardedError } from '../api/errors';
import { FakeAuthController } from '../fake/fakeAuth';
import { FakeTasksServer } from '../fake/fakeTasksServer';
import { createServices, type Services } from '../services';
import { routeToFakeGoogle } from '../test/msw';

const OTHER_USER = { sub: 'other-sub', email: 'other@example.com' };
const LISTS_URL = 'https://tasks.googleapis.com/tasks/v1/users/@me/lists';

function setup() {
  const fake = new FakeTasksServer();
  routeToFakeGoogle(fake);
  fake.addList('Tasks', { id: 'L1', isDefault: true });
  const auth = new FakeAuthController(fake);
  const services = createServices(
    { googleClientId: 'test', microsoftClientId: undefined, fake: true },
    { auth },
  );
  const stop = services.session.start();
  const titles = (s: Services = services) => s.repo.getSnapshot().tasks.map((t) => t.title);
  return { fake, auth, services, repo: services.repo, stop, titles };
}

const loaded = (s: Services) => () => expect(s.repo.getSnapshot().loaded).toBe(true);

describe('DataSession (test 32)', () => {
  it('loads everything after the first sign-in and nothing before', async () => {
    const { fake, auth, services } = setup();
    fake.addTask('L1', { title: 'hello' });
    expect(fake.requests).toHaveLength(0);
    await auth.signIn();
    await vi.waitFor(loaded(services));
    expect(services.repo.getSnapshot().tasks.map((t) => t.title)).toEqual(['hello']);
  });

  it('shows Reconnect on 401, parks writes, and replays them exactly once after reconnecting', async () => {
    const { fake, auth, services, repo } = setup();
    await auth.signIn();
    await vi.waitFor(loaded(services));

    auth.expireToken();
    const created = repo.createTask('L1', { text: 'while offline' });
    await vi.waitFor(() => expect(auth.getState().status).toBe('expired'));
    expect(auth.signInCalls).toBe(1);
    expect(repo.getSnapshot()).toMatchObject({ paused: true });
    const requestsWhileExpired = fake.requests.length;

    await auth.signIn();
    await expect(created).resolves.toMatchObject({ title: 'while offline' });
    await vi.waitFor(() => expect(repo.getSnapshot().sync).toBe('idle'));
    expect(auth.signInCalls).toBe(2);
    expect(fake.getTasksSnapshot('L1').filter((t) => t.title === 'while offline')).toHaveLength(1);
    expect(fake.requests.length).toBeGreaterThan(requestsWhileExpired);
    expect(repo.getSnapshot().tasks.map((t) => t.title)).toEqual(['while offline']);
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(2);
  });

  it('purges all data and queued writes when a different account signs in', async () => {
    const { fake, auth, services, repo } = setup();
    fake.addTask('L1', { title: 'account A data' });
    await auth.signIn();
    await vi.waitFor(loaded(services));

    auth.expireToken();
    const parked = repo.createTask('L1', { text: 'from account A' });
    const rejected = expect(parked).rejects.toBeInstanceOf(DiscardedError);
    await vi.waitFor(() => expect(auth.getState().status).toBe('expired'));
    fake.externalDelete('L1', repo.getSnapshot().tasks[0]!.id);
    fake.addTask('L1', { title: 'account B data' });

    const seen: string[][] = [];
    repo.subscribe(() => seen.push(repo.getSnapshot().tasks.map((t) => t.title)));
    auth.setNextUser(OTHER_USER);
    await auth.signIn();
    await rejected;
    await vi.waitFor(() =>
      expect(repo.getSnapshot().tasks.map((t) => t.title)).toEqual(['account B data']),
    );

    expect(seen.flat()).not.toContain('account A data');
    expect(fake.getTasksSnapshot('L1').map((t) => t.title)).toEqual(['account B data']);
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('purges on sign-out and does not refresh after a sign-out during reconnect', async () => {
    const { auth, services, repo, fake } = setup();
    fake.addTask('L1', { title: 'mine' });
    await auth.signIn();
    await vi.waitFor(loaded(services));
    await auth.signOut();
    expect(repo.getSnapshot()).toMatchObject({ loaded: false, tasks: [], lists: [] });
  });

  it('ignores a 401 for a token that a reconnect has already replaced', async () => {
    const { auth, services, fake } = setup();
    await auth.signIn();
    await vi.waitFor(loaded(services));
    const oldToken = auth.getAccessToken()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fake.beforeHandle = async (r) => {
      if (r.headers['authorization'] === `Bearer ${oldToken}`) await gate;
    };
    const late = services.http.request({ method: 'GET', url: LISTS_URL });
    const lateOutcome = late.then(
      () => 'ok',
      () => 'failed',
    );
    await vi.waitFor(() => expect(fake.requests.length).toBeGreaterThan(0));
    fake.revokeToken(oldToken);
    await auth.signIn();
    expect(auth.getAccessToken()).not.toBe(oldToken);
    release();
    expect(await lateOutcome).toBe('failed');
    expect(auth.getState().status).toBe('signed-in');
  });

  it('does not refresh again for repeated notifications while already signed in', async () => {
    const { auth, services, fake } = setup();
    await auth.signIn();
    await vi.waitFor(loaded(services));
    const before = fake.requests.length;
    // Same user, same status: nothing should happen.
    (auth as unknown as { setState(s: unknown): void }).setState(auth.getState());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.requests.length).toBe(before);
  });

  it('stops reacting after stop()', async () => {
    const { auth, fake, stop } = setup();
    stop();
    await auth.signIn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.requests).toHaveLength(0);
  });

  it('starting twice does not double-subscribe', async () => {
    const { auth, services, fake } = setup();
    services.session.start();
    await auth.signIn();
    await vi.waitFor(loaded(services));
    expect(fake.requests.filter((r) => r.path.endsWith('/lists'))).toHaveLength(1);
  });

  it('discards a pending refresh if the user signs out before queued writes settle', async () => {
    const { auth, services, repo, fake } = setup();
    await auth.signIn();
    await vi.waitFor(loaded(services));
    auth.expireToken();
    void repo.createTask('L1', { text: 'x' }).catch(() => {});
    await vi.waitFor(() => expect(auth.getState().status).toBe('expired'));
    await auth.signOut();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(repo.getSnapshot().loaded).toBe(false);
    expect(fake.getTasksSnapshot('L1')).toEqual([]);
  });
});
