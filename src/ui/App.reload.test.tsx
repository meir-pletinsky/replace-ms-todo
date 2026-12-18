import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FakeTasksServer } from '../fake';
import { renderApp } from '../test/renderApp';

const navButton = (name: string): HTMLElement =>
  within(screen.getByRole('navigation')).getByRole('button', { name: new RegExp(`^${name}`) });

const googleData = (server: FakeTasksServer): string =>
  JSON.stringify(
    server.getListsSnapshot().map((list) => ({
      list,
      tasks: server.getTasksSnapshot(list.id),
    })),
  );

describe('reload (acceptance 27)', () => {
  it('forgets every piece of UI state and leaves the Google data untouched', async () => {
    const first = await renderApp();
    await first.user.click(navButton('Home'));
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await first.user.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'Fix');
    await screen.findByText('1 result');
    await first.user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'he');
    expect(document.documentElement.lang).toBe('he');
    const before = googleData(first.server);

    first.unmount();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();

    const reloaded = await renderApp({ server: first.server });

    expect(await screen.findByRole('heading', { level: 1, name: 'All' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(await screen.findByText('Buy groceries')).toBeInTheDocument();

    expect(googleData(reloaded.server)).toBe(before);
    expect(reloaded.requests.filter((request) => request.method !== 'GET')).toEqual([]);
  });
});
