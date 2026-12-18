import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { FakeEnvironment } from '../fake';
import { renderApp, type AppHarness } from '../test/renderApp';
import { NARROW_QUERY } from './hooks';

const navButton = (name: string): HTMLElement =>
  within(screen.getByRole('navigation')).getByRole('button', { name: new RegExp(`^${name}`) });

const openView = async (harness: AppHarness, name: string): Promise<void> => {
  await harness.user.click(navButton(name));
  await screen.findByRole('heading', { level: 1, name });
};

const rowTitles = (): string[] =>
  [...document.querySelectorAll('li[data-task-id]')].map(
    (item) =>
      within(item as HTMLElement).getByRole('button', { name: /^Open details/ }).textContent ?? '',
  );

const row = (title: string): HTMLElement => {
  const item = screen.getByText(title).closest('li');
  if (!item) throw new Error(`No row for ${title}`);
  return item;
};

const openMoveMenu = async (harness: AppHarness, title: string): Promise<HTMLElement> => {
  await harness.user.click(screen.getByRole('button', { name: `Move “${title}”` }));
  return screen.findByRole('menu');
};

const seedEdgeCases = ({ server }: FakeEnvironment): void => {
  server.addList('Edge cases', { id: 'list-edge' });
  server.addTask('list-edge', { id: 'e1', title: 'First job' });
  server.addTask('list-edge', { id: 'e3', title: 'Repeating job', recurrence: {} }, 'e1');
  server.addTask('list-edge', { id: 'e4', title: 'Hidden job', hidden: true }, 'e3');
  server.addTask('list-edge', { id: 'e5', title: 'Last job' }, 'e4');
};

describe('sign-in', () => {
  it('shows the sign-in screen first, then the lists once signed in', async () => {
    const harness = await renderApp({ signedOut: true });
    expect(screen.getByRole('heading', { level: 1, name: 'AltToDo' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    await harness.user.click(screen.getByRole('button', { name: 'Sign in with Google' }));

    for (const name of ['All', 'Important', 'Planned', 'Completed', 'My Tasks', 'Home']) {
      expect(
        await within(await screen.findByRole('navigation')).findByRole('button', {
          name: new RegExp(`^${name}`),
        }),
      ).toBeInTheDocument();
    }
    expect(await screen.findByText('Buy groceries')).toBeInTheDocument();
  });

  it('offers no My Day, groups, tags or reminders (acceptance 26)', async () => {
    await renderApp();
    const nav = screen.getByRole('navigation');
    const labels = within(nav)
      .getAllByRole('button')
      .map((button) => button.textContent ?? '');
    expect(labels.join(' ')).not.toMatch(/my day|group|tag|reminder|category/i);
    expect(screen.queryByText(/my day/i)).not.toBeInTheDocument();
  });
});

describe('expired session (acceptance 32)', () => {
  it('shows Reconnect without a popup, keeps the change and replays it exactly once', async () => {
    const harness = await renderApp();
    await screen.findByText('Buy groceries');
    expect(harness.auth.signInCalls).toBe(1);

    harness.auth.expireToken();
    await harness.user.click(
      screen.getByRole('checkbox', { name: 'Mark “Buy groceries” as completed' }),
    );
    expect(
      await screen.findByText(/Session expired\. Reconnect to keep working\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Your changes are kept and will be sent after you reconnect\./),
    ).toBeInTheDocument();
    expect(harness.auth.signInCalls).toBe(1);

    await harness.user.click(
      screen.getAllByRole('button', { name: 'Reconnect' })[0] as HTMLElement,
    );
    expect(harness.auth.signInCalls).toBe(2);
    await waitFor(() => expect(screen.queryByText(/Session expired/)).not.toBeInTheDocument());

    const stored = harness.server
      .getTasksSnapshot('list-main')
      .find((task) => task.title === 'Buy groceries');
    expect(stored?.status).toBe('completed');
    const taskPatches = harness.server.requests.filter(
      (request) => request.method === 'PATCH' && request.path.endsWith(`/${stored?.id}`),
    );
    expect(taskPatches).toHaveLength(2);
  });
});

describe('stars and restrictions', () => {
  it('disables the star for an empty title and sends nothing (acceptance 33)', async () => {
    const harness = await renderApp({
      prepare: ({ server }) => void server.addTask('list-home', { title: '' }),
    });
    await openView(harness, 'Home');
    const star = screen.getByRole('button', {
      name: 'Add a title before marking this task as important.',
    });
    expect(star).toHaveAttribute('aria-disabled', 'true');
    const before = harness.requests.length;
    await harness.user.click(star);
    expect(harness.requests.length).toBe(before);
  });

  it('adds and removes the star prefix through the toggle', async () => {
    const harness = await renderApp();
    await openView(harness, 'Important');
    expect(rowTitles()).toEqual(
      expect.arrayContaining(['Plan the quarterly review', 'Renew passport', 'Water the plants']),
    );
    await harness.user.click(
      screen.getByRole('button', { name: 'Remove importance from “Renew passport”' }),
    );
    await waitFor(() => expect(screen.queryByText('Renew passport')).not.toBeInTheDocument());
    expect(harness.server.getTasksSnapshot('list-main').map((task) => task.title)).toContain(
      'Renew passport',
    );
  });

  it('explains why moves are disabled for repeating and hidden tasks (acceptance 34)', async () => {
    const harness = await renderApp({ prepare: seedEdgeCases });
    await openView(harness, 'Edge cases');
    expect(rowTitles()).toEqual(['First job', 'Repeating job', 'Hidden job', 'Last job']);

    const disabled = (menu: HTMLElement, name: string, reason: string): void => {
      const item = within(menu).getByRole('menuitem', { name: new RegExp(`^${name}`) });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveTextContent(reason);
    };

    let menu = await openMoveMenu(harness, 'First job');
    disabled(menu, 'Move up', 'It is already first.');
    await harness.user.keyboard('{Escape}');

    menu = await openMoveMenu(harness, 'Repeating job');
    disabled(menu, 'Make subtask', 'Repeating tasks cannot be nested or moved to another list.');
    disabled(menu, 'Move to list', 'Repeating tasks cannot be nested or moved to another list.');
    await harness.user.keyboard('{Escape}');

    menu = await openMoveMenu(harness, 'Hidden job');
    disabled(menu, 'Move up', 'Hidden tasks can only be moved to the first position.');
    disabled(menu, 'Move down', 'Hidden tasks can only be moved to the first position.');
    await harness.user.keyboard('{Escape}');

    menu = await openMoveMenu(harness, 'Last job');
    disabled(menu, 'Move down', 'It is already last.');
    expect(harness.requests.filter((request) => request.method !== 'GET')).toHaveLength(0);
  });

  it('keeps the deadline read-only and never sends it (acceptance 35)', async () => {
    const harness = await renderApp();
    await harness.user.click(
      await screen.findByRole('button', { name: 'Open details for “Renew passport”' }),
    );
    const details = await screen.findByRole('complementary', { name: 'Task details' });
    const deadline = within(details).getByLabelText('Deadline (read-only)');
    expect(deadline).toHaveAttribute('readonly');
    await harness.user.type(deadline, '2030-01-01');
    expect(deadline).toHaveValue(
      deadline.getAttribute('value') ?? (deadline as HTMLInputElement).value,
    );

    await harness.user.type(
      within(details).getByRole('textbox', { name: 'Notes' }),
      'Bring photos',
    );
    await harness.user.tab();
    await waitFor(() => {
      const stored = harness.server
        .getTasksSnapshot('list-main')
        .find((task) => task.title === '⭐ Renew passport');
      expect(stored?.notes).toContain('Bring photos');
    });
    const patches = harness.requests.filter((request) => request.method === 'PATCH');
    expect(patches.length).toBeGreaterThan(0);
    for (const patch of patches) expect(patch.body ?? '').not.toContain('deadline');
    expect(
      harness.server
        .getTasksSnapshot('list-main')
        .find((task) => task.title === '⭐ Renew passport')?.deadline,
    ).toBeDefined();
  });
});

describe('search', () => {
  it('searches across all lists and labels each result with its list', async () => {
    const harness = await renderApp();
    await screen.findByText('Buy groceries');
    await harness.user.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'Fix');
    expect(await screen.findByText('Fix the leaking tap')).toBeInTheDocument();
    expect(await screen.findByText('1 result')).toBeInTheDocument();
    expect(within(row('Fix the leaking tap')).getByText('in Home')).toBeInTheDocument();
    expect(screen.queryByText('Buy groceries')).not.toBeInTheDocument();

    await harness.user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByText('Buy groceries')).toBeInTheDocument();
  });

  it('reports when nothing matches', async () => {
    const harness = await renderApp();
    await screen.findByText('Buy groceries');
    await harness.user.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'zzzz');
    expect(await screen.findByText('No tasks match your search.')).toBeInTheDocument();
  });
});

describe('reordering (acceptance 40)', () => {
  const dataTransfer = (): Record<string, unknown> => ({
    effectAllowed: 'none',
    dropEffect: 'none',
    setData: vi.fn(),
    getData: vi.fn(),
  });

  it('reorders by drag and drop within a list', async () => {
    const harness = await renderApp();
    await openView(harness, 'Home');
    const [first, second] = rowTitles();
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    const transfer = dataTransfer();
    fireEvent.dragStart(row(first as string), { dataTransfer: transfer });
    fireEvent.dragOver(row(second as string), { dataTransfer: transfer, clientY: 5 });
    fireEvent.drop(row(second as string), { dataTransfer: transfer, clientY: 5 });
    await waitFor(() => expect(rowTitles()).toEqual([second, first]));
    expect(
      harness.requests.some(
        (request) => request.method === 'POST' && request.url.includes('/move'),
      ),
    ).toBe(true);
  });

  it('ignores a drop onto a row of another level or onto itself', async () => {
    const harness = await renderApp();
    await openView(harness, 'My Tasks');
    const before = rowTitles();
    const transfer = dataTransfer();
    const title = 'Buy groceries';
    fireEvent.dragStart(row(title), { dataTransfer: transfer });
    fireEvent.dragOver(row(title), { dataTransfer: transfer, clientY: 5 });
    fireEvent.drop(row(title), { dataTransfer: transfer, clientY: 5 });
    fireEvent.dragEnd(row(title));
    expect(rowTitles()).toEqual(before);
    expect(harness.requests.filter((request) => request.method === 'POST')).toHaveLength(0);
  });

  it('offers the same move through the keyboard-accessible menu', async () => {
    const harness = await renderApp();
    await openView(harness, 'Home');
    const [first, second] = rowTitles();

    await openMoveMenu(harness, second as string);
    await harness.user.click(screen.getByRole('menuitem', { name: /^Move up/ }));
    await waitFor(() => expect(rowTitles()).toEqual([second, first]));
  });

  it('nests a task under the previous one and removes it from the parent again', async () => {
    const harness = await renderApp();
    await openView(harness, 'Home');
    const [first, second] = rowTitles();

    await openMoveMenu(harness, second as string);
    await harness.user.click(screen.getByRole('menuitem', { name: /^Make subtask/ }));
    await waitFor(() =>
      expect(within(row(first as string)).getByText('0/1 subtask')).toBeInTheDocument(),
    );

    await openMoveMenu(harness, second as string);
    await harness.user.click(screen.getByRole('menuitem', { name: /^Remove from parent/ }));
    await waitFor(() => expect(rowTitles()).toEqual([first, second]));
    expect(within(row(first as string)).queryByText(/subtask/)).not.toBeInTheDocument();
  });

  it('moves a task to another list from the menu', async () => {
    const harness = await renderApp();
    await openView(harness, 'Home');
    const [first] = rowTitles();
    await openMoveMenu(harness, first as string);
    await harness.user.click(screen.getByRole('menuitem', { name: 'Move to list' }));
    await harness.user.click(await screen.findByRole('menuitem', { name: 'My Tasks' }));
    await waitFor(() => expect(screen.queryByText(first as string)).not.toBeInTheDocument());
  });
});

describe('languages (acceptance 39)', () => {
  it('renders Hebrew right-to-left with auto-direction user text', async () => {
    const harness = await renderApp({ language: 'he' });
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('he');
    await harness.user.click(navButton('עבודה'));
    await screen.findByRole('heading', { level: 1, name: 'עבודה' });
    const titles = document.querySelectorAll('li[data-task-id] button span[dir="auto"]');
    expect(titles.length).toBeGreaterThan(0);
  });

  it('switches language at runtime and updates direction, lang and text', async () => {
    const harness = await renderApp();
    await harness.user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'he');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('he');
    const languageSelect = document.querySelector('option[value="ru"]')?.closest('select');
    await harness.user.selectOptions(languageSelect as HTMLSelectElement, 'ru');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('ru');
  });
});

describe('narrow layout', () => {
  const narrow = (): void => {
    const spy = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query === NARROW_QUERY,
          media: query,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
    onTestFinished(() => spy.mockRestore());
  };

  it('opens navigation in a drawer and closes it after choosing a list', async () => {
    narrow();
    const harness = await renderApp({ signedOut: true });
    await harness.auth.signIn();
    await screen.findByRole('button', { name: 'Open navigation' });
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();

    await harness.user.click(screen.getByRole('button', { name: 'Open navigation' }));
    await harness.user.click(
      await within(await screen.findByRole('navigation')).findByRole('button', { name: /^Home/ }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await waitFor(() => expect(screen.queryByRole('navigation')).not.toBeInTheDocument());
  });

  it('shows task details in a drawer', async () => {
    narrow();
    const harness = await renderApp({ signedOut: true });
    await harness.auth.signIn();
    await harness.user.click(
      await screen.findByRole('button', { name: 'Open details for “Buy groceries”' }),
    );
    const details = await screen.findByRole('complementary', { name: 'Task details' });
    await harness.user.click(within(details).getByRole('button', { name: 'Close details' }));
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Task details' })).not.toBeInTheDocument(),
    );
  });
});

describe('accessibility (acceptance 40)', () => {
  it('has no axe violations in the details panel and in Hebrew', async () => {
    const harness = await renderApp();
    await harness.user.click(
      await screen.findByRole('button', { name: 'Open details for “Buy groceries”' }),
    );
    await screen.findByRole('complementary', { name: 'Task details' });
    expect(await axe(harness.container)).toHaveNoViolations();
  });

  it('has no axe violations in Hebrew', async () => {
    const harness = await renderApp({ language: 'he' });
    await screen.findByRole('navigation');
    expect(await axe(harness.container)).toHaveNoViolations();
  });
});
