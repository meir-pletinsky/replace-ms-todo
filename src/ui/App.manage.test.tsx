import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readConfig } from '../config';
import { MAX_NOTES_LENGTH } from '../domain/types';
import { createServices } from '../services';
import { renderApp, type AppHarness } from '../test/renderApp';
import { App } from './App';

const navButton = (name: string): HTMLElement =>
  within(screen.getByRole('navigation')).getByRole('button', { name: new RegExp(`^${name}`) });

const openView = async (harness: AppHarness, name: string): Promise<void> => {
  await harness.user.click(navButton(name));
  await screen.findByRole('heading', { level: 1, name });
};

const openDetails = async (harness: AppHarness, title: string): Promise<HTMLElement> => {
  await harness.user.click(
    await screen.findByRole('button', { name: `Open details for “${title}”` }),
  );
  return screen.findByRole('complementary', { name: 'Task details' });
};

const listActions = async (harness: AppHarness, list: string, item: string): Promise<void> => {
  await harness.user.click(screen.getByRole('button', { name: `Actions for “${list}”` }));
  await harness.user.click(await screen.findByRole('menuitem', { name: item }));
};

const serverTitles = (harness: AppHarness, listId: string): string[] =>
  harness.server.getTasksSnapshot(listId).map((task) => task.title);

describe('lists', () => {
  it('creates, renames and deletes lists', async () => {
    const harness = await renderApp();

    await harness.user.click(screen.getByRole('button', { name: 'New list' }));
    await harness.user.type(
      await screen.findByRole('textbox', { name: 'List name' }),
      'Errands{Enter}',
    );
    expect(
      await within(await screen.findByRole('navigation')).findByText('Errands'),
    ).toBeInTheDocument();
    expect(harness.server.getListsSnapshot().map((list) => list.title)).toContain('Errands');

    await listActions(harness, 'Errands', 'Rename list');
    const input = await screen.findByRole('textbox', { name: 'List name' });
    expect(input).toHaveValue('Errands');
    await harness.user.clear(input);
    await harness.user.type(input, 'Chores{Enter}');
    expect(
      await within(await screen.findByRole('navigation')).findByText('Chores'),
    ).toBeInTheDocument();
    expect(harness.server.getListsSnapshot().map((list) => list.title)).toContain('Chores');

    await openView(harness, 'Chores');
    await listActions(harness, 'Chores', 'Delete list');
    const dialog = await screen.findByRole('alertdialog');
    await harness.user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('heading', { level: 1, name: 'All' });
    expect(harness.server.getListsSnapshot().map((list) => list.title)).not.toContain('Chores');
  });

  it('does not create a list from blank text and lets the dialog be cancelled', async () => {
    const harness = await renderApp();
    await harness.user.click(screen.getByRole('button', { name: 'New list' }));
    const dialog = await screen.findByRole('dialog');
    await harness.user.type(within(dialog).getByRole('textbox', { name: 'List name' }), '   ');
    expect(within(dialog).getByRole('button', { name: 'Create' })).toBeDisabled();
    await harness.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(harness.requests.filter((request) => request.method === 'POST')).toHaveLength(0);
  });

  it('clears completed tasks only after confirmation', async () => {
    const harness = await renderApp();
    await listActions(harness, 'My Tasks', 'Clear completed');
    const dialog = await screen.findByRole('alertdialog');
    await harness.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(harness.requests.some((request) => request.url.endsWith('/clear'))).toBe(false);

    await listActions(harness, 'My Tasks', 'Clear completed');
    await harness.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Clear completed',
      }),
    );
    await waitFor(() =>
      expect(harness.requests.some((request) => request.url.endsWith('/clear'))).toBe(true),
    );
  });

  it('shows the About dialog with the unsupported-feature list', async () => {
    const harness = await renderApp();
    await harness.user.click(screen.getByRole('button', { name: 'About and limitations' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/My Day/)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Read the privacy notice' })).toHaveAttribute(
      'href',
      `${window.location.origin}/privacy.html`,
    );
    await harness.user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('inline title editing', () => {
  it('renames on double-click and Enter, keeping the star', async () => {
    const harness = await renderApp();
    await openView(harness, 'Home');
    await harness.user.dblClick(
      screen.getByRole('button', { name: 'Open details for “Water the plants”' }),
    );
    const input = await screen.findByRole('textbox', { name: 'Title of “Water the plants”' });
    await harness.user.clear(input);
    await harness.user.type(input, 'Water the garden{Enter}');
    await waitFor(() =>
      expect(serverTitles(harness, 'list-home')).toContain('⭐ Water the garden'),
    );
  });

  it('cancels with Escape and ignores an unchanged title', async () => {
    const harness = await renderApp();
    await openView(harness, 'Home');
    const open = screen.getByRole('button', { name: 'Open details for “Fix the leaking tap”' });
    open.focus();
    await harness.user.keyboard('{F2}');
    await harness.user.type(
      await screen.findByRole('textbox', { name: /^Title of/ }),
      'zzz{Escape}',
    );
    expect(screen.getByText('Fix the leaking tap')).toBeInTheDocument();

    await harness.user.dblClick(
      screen.getByRole('button', { name: 'Open details for “Fix the leaking tap”' }),
    );
    await harness.user.type(await screen.findByRole('textbox', { name: /^Title of/ }), '{Enter}');
    expect(harness.requests.filter((request) => request.method === 'PATCH')).toHaveLength(0);
  });
});

describe('details panel', () => {
  it('edits title, completion, star and scheduled date', async () => {
    const harness = await renderApp();
    const details = await openDetails(harness, 'Buy groceries');

    const title = within(details).getByRole('textbox', { name: 'Title' });
    await harness.user.clear(title);
    await harness.user.type(title, 'Buy more groceries{Enter}');
    await waitFor(() => expect(serverTitles(harness, 'list-main')).toContain('Buy more groceries'));

    const dueInput = details.querySelector('input[type="date"]') as HTMLInputElement;
    fireEvent.change(dueInput, { target: { value: '2031-05-06' } });
    await waitFor(() =>
      expect(
        harness.server
          .getTasksSnapshot('list-main')
          .find((task) => task.title === 'Buy more groceries')?.due,
      ).toMatch(/^2031-05-06/),
    );
    await harness.user.click(within(details).getByRole('button', { name: 'Clear date' }));
    await waitFor(() =>
      expect(
        harness.server
          .getTasksSnapshot('list-main')
          .find((task) => task.title === 'Buy more groceries')?.due,
      ).toBeUndefined(),
    );

    await harness.user.click(
      within(details).getByRole('button', { name: 'Mark “Buy more groceries” as important' }),
    );
    await waitFor(() =>
      expect(serverTitles(harness, 'list-main')).toContain('⭐ Buy more groceries'),
    );

    await harness.user.click(within(details).getByRole('checkbox', { name: 'Completed' }));
    await waitFor(() =>
      expect(
        harness.server
          .getTasksSnapshot('list-main')
          .find((task) => task.title === '⭐ Buy more groceries')?.status,
      ).toBe('completed'),
    );

    await harness.user.click(within(details).getByRole('button', { name: 'Close details' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
  });

  it('rejects over-long notes locally and does not send them', async () => {
    const harness = await renderApp();
    const details = await openDetails(harness, 'Buy groceries');
    const notes = within(details).getByRole('textbox', { name: /^Notes/ });
    fireEvent.change(notes, { target: { value: 'x'.repeat(MAX_NOTES_LENGTH + 1) } });
    expect(await within(details).findByText(/Notes can have at most/)).toBeInTheDocument();
    fireEvent.blur(notes);
    expect(harness.requests.filter((request) => request.method === 'PATCH')).toHaveLength(0);
  });

  it('adds subtasks, opens one and deletes the parent with a cascade warning', async () => {
    const harness = await renderApp();
    const details = await openDetails(harness, 'Plan the quarterly review');
    expect(within(details).getByText('Collect the numbers')).toBeInTheDocument();

    await harness.user.type(
      within(details).getByRole('textbox', { name: 'Add a subtask' }),
      'Book the room{Enter}',
    );
    expect(await within(details).findByText('Book the room')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        harness.server.getTasksSnapshot('list-main').find((task) => task.title === 'Book the room')
          ?.parent,
      ).toBeDefined(),
    );

    await harness.user.click(within(details).getByRole('button', { name: 'Collect the numbers' }));
    const subDetails = await screen.findByRole('complementary', { name: 'Task details' });
    expect(within(subDetails).getByRole('textbox', { name: 'Title' })).toHaveValue(
      'Collect the numbers',
    );
    expect(within(subDetails).queryByRole('region', { name: 'Subtasks' })).not.toBeInTheDocument();

    await harness.user.click(
      within(details).queryByRole('button', { name: 'Close details' }) ??
        within(subDetails).getByRole('button', { name: 'Close details' }),
    );
    const parent = await openDetails(harness, 'Plan the quarterly review');
    await harness.user.click(within(parent).getByRole('button', { name: 'Delete task' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/subtask/)).toBeInTheDocument();
    await harness.user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(screen.queryByText('Plan the quarterly review')).not.toBeInTheDocument(),
    );
    expect(serverTitles(harness, 'list-main')).not.toContain('⭐ Plan the quarterly review');
  });

  it('moves a task to another list from the details panel', async () => {
    const harness = await renderApp();
    const details = await openDetails(harness, 'Read a book');
    await harness.user.selectOptions(within(details).getByLabelText('List'), 'list-home');
    await waitFor(() => expect(serverTitles(harness, 'list-home')).toContain('Read a book'));
  });
});

describe('views and controls', () => {
  it('changes sorting, grouping and the completed section', async () => {
    const harness = await renderApp();
    await harness.user.selectOptions(screen.getByRole('combobox', { name: 'Group by' }), 'date');
    expect(await screen.findAllByRole('heading', { level: 2 })).not.toHaveLength(0);

    await harness.user.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'title');
    await openView(harness, 'My Tasks');
    const toggle = await screen.findByRole('button', { name: /^Completed \(/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await harness.user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Send invoice')).toBeInTheDocument();
    expect(screen.getByText('Switch to Manual sort to reorder by dragging.')).toBeInTheDocument();
  });

  it('shows Planned and Completed views and adds tasks into them', async () => {
    const harness = await renderApp();
    await openView(harness, 'Planned');
    expect(await screen.findByText('Buy groceries')).toBeInTheDocument();
    await harness.user.type(screen.getByRole('textbox', { name: 'Add a task' }), 'Pay rent{Enter}');
    await waitFor(() => expect(serverTitles(harness, 'list-main')).toContain('Pay rent'));
    expect(
      harness.server.getTasksSnapshot('list-main').find((task) => task.title === 'Pay rent')?.due,
    ).toBeDefined();

    await openView(harness, 'Important');
    await harness.user.type(screen.getByRole('textbox', { name: 'Add a task' }), 'Call mum{Enter}');
    await waitFor(() => expect(serverTitles(harness, 'list-main')).toContain('⭐ Call mum'));

    await openView(harness, 'Completed');
    expect(await screen.findByText('Send invoice')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Add a task' })).not.toBeInTheDocument();
  });

  it('refreshes on demand and picks up external edits', async () => {
    const harness = await renderApp();
    harness.server.externalEdit('list-main', 'review', { title: '⭐ Plan the yearly review' });
    await harness.user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Plan the yearly review')).toBeInTheDocument();
  });
});

describe('failures', () => {
  it('shows a dismissible error when Google rejects a change', async () => {
    const harness = await renderApp();
    await screen.findByText('Buy groceries');
    harness.server.fail({ match: (request) => request.method === 'PATCH', status: 400 });
    await harness.user.click(
      screen.getByRole('checkbox', { name: 'Mark “Buy groceries” as completed' }),
    );
    expect(await screen.findByText('Google rejected this change.')).toBeInTheDocument();
    await harness.user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Google rejected this change.')).not.toBeInTheDocument();
  });

  it('flags a list that failed to load and recovers with Retry', async () => {
    const harness = await renderApp({
      allowFailedLists: true,
      prepare: ({ server }) =>
        server.fail({
          match: (request) => request.method === 'GET' && request.path.includes('/list-home/tasks'),
          status: 400,
          times: 5,
        }),
    });
    expect(await screen.findByText(/Some lists could not be loaded/)).toBeInTheDocument();
    expect(within(screen.getByRole('navigation')).getByText('Failed to load')).toBeInTheDocument();

    harness.server.clearFaults();
    await harness.user.click(navButton('Home'));
    await screen.findByText('This list could not be loaded.');
    const retryButtons = screen.getAllByRole('button', { name: 'Retry' });
    await harness.user.click(retryButtons[retryButtons.length - 1] as HTMLElement);
    expect(await screen.findByText('Fix the leaking tap')).toBeInTheDocument();
  });
});

describe('account', () => {
  it('signs out to the sign-in screen and clears the data', async () => {
    const harness = await renderApp();
    await harness.user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
    expect(screen.queryByText('Buy groceries')).not.toBeInTheDocument();
    expect(harness.services.repo.getSnapshot().tasks).toHaveLength(0);
  });

  it('asks for the account chooser when switching accounts', async () => {
    const harness = await renderApp();
    expect(screen.getByText('Signed in as Demo User')).toBeInTheDocument();
    await harness.user.click(screen.getByRole('button', { name: 'Use a different account' }));
    expect(harness.auth.signInCalls).toBe(2);
  });

  it('explains a failed sign-in', async () => {
    const harness = await renderApp({ signedOut: true });
    harness.auth.failNextSignIn({ kind: 'popup_closed' });
    await harness.user.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(
      await screen.findByText('The sign-in window was closed before it finished.'),
    ).toBeInTheDocument();
  });

  it('shows a clear not-configured state when no Google client ID is set', () => {
    const services = createServices(readConfig({}, false));
    render(<App services={services} />);
    expect(screen.getByText(/not configured/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeDisabled();
  });
});
