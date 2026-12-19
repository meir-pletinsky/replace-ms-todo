import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { parseExportFile } from '../../import/exportFile';
import { renderApp, type AppHarness } from '../../test/renderApp';

interface Downloads {
  blobs: Blob[];
  names: string[];
}

/** jsdom cannot download: capture the Blob and file name that an anchor click would save. */
function captureDownloads(): Downloads {
  const downloads: Downloads = { blobs: [], names: [] };
  const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: (blob: Blob) => {
      downloads.blobs.push(blob);
      return `blob:test/${downloads.blobs.length}`;
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.names.push(this.download);
  });
  onTestFinished(() => {
    click.mockRestore();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: original.create });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: original.revoke });
  });
  return downloads;
}

const nav = () => screen.getByRole('navigation');
// After a modal closes Fluent restores the page's accessibility a moment later.
const awaitNav = () => screen.findByRole('navigation');
const openDialog = async (harness: AppHarness, button: string, name: string) => {
  await harness.user.click(within(await awaitNav()).getByRole('button', { name: button }));
  return screen.findByRole('dialog', { name });
};
const openImport = (harness: AppHarness) => openDialog(harness, 'Import', 'Import tasks');
const jsonFile = (content: string) =>
  new File([content], 'tasks.json', { type: 'application/json' });
const includeBox = (list: string) => screen.getByRole('checkbox', { name: `Import “${list}”` });
const sortedTitles = (harness: AppHarness, listId: string, parent?: string): string[] =>
  harness.server
    .getTasksSnapshot(listId)
    .filter((task) => task.parent === parent)
    .sort((a, b) => (a.position ?? '').localeCompare(b.position ?? ''))
    .map((task) => task.title ?? '');
const listIdByTitle = (harness: AppHarness, title: string): string => {
  const list = harness.server.getListsSnapshot().find((entry) => entry.title === title);
  if (!list?.id) throw new Error(`No list ${title}`);
  return list.id;
};

async function importFromMicrosoft(harness: AppHarness): Promise<void> {
  await openImport(harness);
  await harness.user.click(screen.getByRole('button', { name: 'Sign in with Microsoft' }));
  await screen.findByRole('dialog', { name: 'Review before importing' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('export', () => {
  it('downloads JSON that can be imported back, and a CSV with a UTF-8 BOM', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp();
    await openDialog(harness, 'Export', 'Export your tasks');

    await harness.user.click(screen.getByRole('button', { name: 'Download JSON' }));
    expect(downloads.names[0]).toMatch(/^alttodo-export-\d{4}-\d{2}-\d{2}\.json$/);
    const plan = parseExportFile(await (downloads.blobs[0] as Blob).text());
    expect(plan.lists.map((list) => list.name)).toEqual(
      expect.arrayContaining(['My Tasks', 'Home', 'עבודה', 'Проекты']),
    );
    const main = plan.lists.find((list) => list.name === 'My Tasks');
    expect(main?.tasks.find((task) => task.text === 'Plan the quarterly review')?.important).toBe(
      true,
    );

    await harness.user.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(downloads.names[1]).toMatch(/\.csv$/);
    const bytes = new Uint8Array(await (downloads.blobs[1] as Blob).arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(await (downloads.blobs[1] as Blob).text()).toContain('Buy groceries');
    expect(await screen.findByText('The export file was downloaded.')).toBeInTheDocument();
  });

  it('is unavailable until every list has loaded', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp({
      allowFailedLists: true,
      prepare: ({ server }) =>
        server.fail({
          match: (request) => request.method === 'GET' && request.path.includes('/list-home/tasks'),
          status: 400,
          times: 5,
        }),
    });
    const dialog = await openDialog(harness, 'Export', 'Export your tasks');
    expect(
      within(dialog).getByText(/Export is available once every list has loaded/),
    ).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Download JSON' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    expect(downloads.blobs).toHaveLength(0);
  });
});

describe('import from Microsoft To Do', () => {
  it('contacts Microsoft only after sign-in, imports, and forgets the session', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp();
    const dialog = await openImport(harness);

    expect(harness.graph.requests).toHaveLength(0);
    expect(harness.microsoft.sessions).toHaveLength(1);
    expect(harness.microsoft.sessions[0]?.prepareCalls).toBe(1);
    expect(await axe(document.body)).toHaveNoViolations();
    expect(within(dialog).getByRole('button', { name: 'Sign in with Microsoft' })).toBeEnabled();

    await harness.user.click(
      within(dialog).getByRole('button', { name: 'Sign in with Microsoft' }),
    );
    await screen.findByRole('dialog', { name: 'Review before importing' });
    expect(harness.graph.requests.length).toBeGreaterThan(0);
    expect(
      harness.graph.requests.every((request) => request.authorization === 'Bearer fake-ms-token-1'),
    ).toBe(true);
    // The token is dropped as soon as the data has been read, before any Google write.
    expect(harness.microsoft.sessions[0]?.disposed).toBe(true);
    expect(harness.requests.filter((request) => request.method === 'POST')).toHaveLength(0);

    expect(includeBox('Tasks')).toBeChecked();
    expect(includeBox('Groceries')).toBeChecked();
    expect(includeBox('Flagged email')).not.toBeChecked();
    expect(screen.getByText('Lists: 3 · Tasks and subtasks: 9')).toBeInTheDocument();
    expect(
      screen.getByText(/Details with no Google Tasks equivalent not kept/),
    ).toBeInTheDocument();
    expect(await axe(document.body)).toHaveNoViolations();

    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import finished' });
    expect(screen.getByText('Lists created: 2 · Tasks created: 8')).toBeInTheDocument();

    const tasksId = listIdByTitle(harness, '🔄 Tasks');
    expect(sortedTitles(harness, tasksId)).toEqual([
      '⭐ Plan the summer holiday',
      'Pay the rent',
      'Renew the library card',
    ]);
    const holiday = harness.server
      .getTasksSnapshot(tasksId)
      .find((task) => task.title === '⭐ Plan the summer holiday');
    expect(sortedTitles(harness, tasksId, holiday?.id)).toEqual([
      'Compare flights',
      'Book the hotel',
    ]);
    expect(holiday?.notes).toBe('Book flights\nCheck passports');
    expect(
      harness.server
        .getTasksSnapshot(tasksId)
        .find((task) => task.title === 'Renew the library card')?.status,
    ).toBe('completed');
    expect(sortedTitles(harness, listIdByTitle(harness, '🔄 Groceries'))).toEqual([
      'Milk',
      'Eggs',
      'לחם',
    ]);
    const googleTitles = harness.server.getListsSnapshot().map((list) => list.title);
    expect(googleTitles).toEqual(expect.arrayContaining(['🔄 Tasks', '🔄 Groceries']));
    expect(googleTitles).not.toContain('🔄 Flagged email');
    expect(googleTitles).not.toContain('Flagged email');

    await harness.user.click(screen.getByRole('button', { name: 'Report (JSON)' }));
    await harness.user.click(screen.getByRole('button', { name: 'Report (CSV)' }));
    const report = JSON.parse(await (downloads.blobs[0] as Blob).text()) as {
      format: string;
      entries: { kind: string; list?: string }[];
    };
    expect(report.format).toBe('alttodo-import-report');
    expect(report.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'list_skipped', list: 'Flagged email' }),
      ]),
    );
    expect(downloads.names[1]).toMatch(/^alttodo-import-report-.*\.csv$/);
    expect(await axe(document.body)).toHaveNoViolations();

    await harness.user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(harness.microsoft.sessions.every((session) => session.disposed)).toBe(true);
    await waitFor(() => expect(within(nav()).getByText('Groceries')).toBeInTheDocument());
  });

  it('lets a skipped list be opted in and a new list be renamed', async () => {
    const harness = await renderApp();
    await importFromMicrosoft(harness);

    await harness.user.click(includeBox('Flagged email'));
    await harness.user.click(includeBox('Groceries'));
    const card = includeBox('Tasks').closest('li') as HTMLElement;
    const name = within(card).getByRole('textbox', { name: 'New list name' });
    await harness.user.clear(name);
    expect(screen.getByRole('button', { name: 'Start import' })).toBeDisabled();
    await harness.user.type(name, 'From Microsoft');
    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import finished' });

    expect(harness.server.getListsSnapshot().map((list) => list.title)).toEqual(
      expect.arrayContaining(['🔄 From Microsoft', '🔄 Flagged email']),
    );
    expect(harness.server.getListsSnapshot().map((list) => list.title)).not.toContain(
      '🔄 Groceries',
    );
  });

  it('names a list Microsoft would not return, imports the rest, and lists what was left out', async () => {
    const harness = await renderApp();
    harness.graph.fail({
      match: (url) => url.pathname.includes('/gl-groceries/tasks'),
      status: 403,
      times: 100,
    });
    await importFromMicrosoft(harness);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Microsoft would not return the tasks of “Groceries” (forbidden (403)), so it is not in this list and will not be imported.',
    );
    expect(screen.queryByRole('checkbox', { name: 'Import “Groceries”' })).not.toBeInTheDocument();
    expect(screen.getByText('Lists: 2 · Tasks and subtasks: 6')).toBeInTheDocument();
    expect(screen.queryByText(/Lists Microsoft would not return: 1/)).not.toBeInTheDocument();

    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    const done = await screen.findByRole('dialog', { name: 'Import finished' });
    expect(within(done).getByText('Needs your attention')).toBeInTheDocument();
    const items = within(done)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(items).toEqual([
      'Lists Microsoft would not return: Groceries (forbidden (403))',
      'Lists skipped: Flagged email',
    ]);
  });

  it('shows only the first few entries needing attention and points to the report for the rest', async () => {
    const harness = await renderApp();
    harness.graph.lists = Array.from({ length: 12 }, (_, index) => ({
      list: { id: `f${index}`, displayName: `Mail ${index}`, wellknownListName: 'flaggedEmails' },
      tasks: [{ id: `t${index}`, title: `Task ${index}` }],
    }));
    await importFromMicrosoft(harness);
    await harness.user.click(includeBox('Mail 0'));
    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    const done = await screen.findByRole('dialog', { name: 'Import finished' });

    expect(within(done).getAllByRole('listitem')).toHaveLength(10);
    expect(within(done).getByText('…and 1 more entry in the report.')).toBeInTheDocument();
  });

  it('shows a not-configured state and never starts a session or contacts Microsoft', async () => {
    const harness = await renderApp({ microsoftConfigured: false });
    const dialog = await openImport(harness);

    expect(within(dialog).getByText(/Microsoft sign-in is not configured/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign in with Microsoft' })).toBeDisabled();
    expect(harness.microsoft.sessions).toHaveLength(0);
    expect(harness.graph.requests).toHaveLength(0);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it.each([
    ['denied', /Access was not granted/],
    ['popup_closed', /sign-in window was closed/],
    ['popup_blocked', /blocked the sign-in window/],
    ['timeout', /sign-in took too long/],
  ] as const)('explains a failed sign-in (%s) and allows trying again', async (kind, message) => {
    const harness = await renderApp();
    const dialog = await openImport(harness);
    harness.microsoft.failNextSignIn(kind);

    await harness.user.click(
      within(dialog).getByRole('button', { name: 'Sign in with Microsoft' }),
    );
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(harness.graph.requests).toHaveLength(0);

    await harness.user.click(
      within(dialog).getByRole('button', { name: 'Sign in with Microsoft' }),
    );
    await screen.findByRole('dialog', { name: 'Review before importing' });
  });

  it('explains a Microsoft read failure and recovers on retry', async () => {
    const harness = await renderApp();
    await openImport(harness);
    harness.graph.fail({ status: 403 });

    await harness.user.click(screen.getByRole('button', { name: 'Sign in with Microsoft' }));
    expect(
      await screen.findByText(/Microsoft did not allow reading your tasks/),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Import tasks' })).toBeInTheDocument();

    await harness.user.click(screen.getByRole('button', { name: 'Sign in with Microsoft' }));
    await screen.findByRole('dialog', { name: 'Review before importing' });
  });

  it('disposes the session when the dialog is cancelled', async () => {
    const harness = await renderApp();
    const dialog = await openImport(harness);
    await harness.user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(harness.microsoft.sessions.every((session) => session.disposed)).toBe(true);

    await importFromMicrosoft(harness);
    await harness.user.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByRole('dialog', { name: 'Import tasks' });
    expect(harness.microsoft.sessions.at(-1)?.disposed).toBe(false);
    await harness.user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(harness.microsoft.sessions.every((session) => session.disposed)).toBe(true);
    expect(harness.server.getListsSnapshot().map((list) => list.title)).not.toContain('🔄 Tasks');
  });

  describe('destination suggestions for lists imported before', () => {
    const destination = (list: string) =>
      within(includeBox(list).closest('li') as HTMLElement).getByRole('combobox', {
        name: 'Destination',
      });
    const withLists =
      (...titles: string[]) =>
      ({ server }: { server: { addList: (title: string) => unknown } }) => {
        for (const title of titles) server.addList(title);
      };

    it('pre-selects the marked list of the same name, imports into it and creates no second list', async () => {
      const harness = await renderApp({ prepare: withLists('🔄 Tasks') });
      const before = harness.server.getListsSnapshot().length;
      await importFromMicrosoft(harness);

      expect(destination('Tasks')).toHaveDisplayValue(
        'Existing list: Tasks (imported from Microsoft)',
      );
      expect(destination('Groceries')).toHaveDisplayValue('A new list');
      expect(
        screen.getByText(
          'Imported from Microsoft before as “Tasks”. It is selected as the destination.',
        ),
      ).toBeVisible();
      // Only lists that would become new copies can be unticked; the pre-selected one is kept.
      expect(screen.getByRole('button', { name: /^Untick lists already/ })).toBeDisabled();
      expect(await axe(document.body)).toHaveNoViolations();

      await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
      await screen.findByRole('dialog', { name: 'Import finished' });
      const titles = harness.server.getListsSnapshot().map((list) => list.title);
      expect(titles.filter((title) => title === '🔄 Tasks')).toHaveLength(1);
      expect(titles).toContain('🔄 Groceries');
      expect(harness.server.getListsSnapshot()).toHaveLength(before + 1);
      expect(sortedTitles(harness, listIdByTitle(harness, '🔄 Tasks'))).toEqual(
        expect.arrayContaining(['Pay the rent']),
      );
    });

    it('matches ignoring case, spacing and Unicode form, and takes the first of several matches', async () => {
      const harness = await renderApp({ prepare: withLists('🔄 tasks', '🔄 TASKS ', '🔄 Tasks') });
      await importFromMicrosoft(harness);

      expect(destination('Tasks')).toHaveDisplayValue(
        'Existing list: tasks (imported from Microsoft)',
      );
    });

    it('keeps a new list for an unmarked list of the same name and warns about it as before', async () => {
      const harness = await renderApp({ prepare: withLists('Tasks', '🔄 Tasks and more') });
      await importFromMicrosoft(harness);

      expect(destination('Tasks')).toHaveDisplayValue('A new list');
      const card = includeBox('Tasks').closest('li') as HTMLElement;
      expect(within(card).getByRole('textbox', { name: 'New list name' })).toHaveValue(
        'Tasks (imported)',
      );
      expect(screen.getByText('Already in Google Tasks as “Tasks”.')).toBeVisible();
      expect(
        within(card).getByRole('option', { name: 'Existing list: Tasks' }),
      ).toBeInTheDocument();
      expect(
        within(card).getByRole('option', {
          name: 'Existing list: Tasks and more (imported from Microsoft)',
        }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Untick lists already/ })).toHaveTextContent(
        '(1)',
      );
    });

    it('lets the user switch a pre-selected list to a new one and keeps a free name ready', async () => {
      const harness = await renderApp({ prepare: withLists('🔄 Tasks') });
      await importFromMicrosoft(harness);

      await harness.user.selectOptions(destination('Tasks'), 'A new list');
      const card = includeBox('Tasks').closest('li') as HTMLElement;
      expect(within(card).getByRole('textbox', { name: 'New list name' })).toHaveValue(
        'Tasks (imported)',
      );
      expect(screen.getByText('Already in Google Tasks as “Tasks”.')).toBeVisible();
    });
  });

  it('stops when asked and keeps what was already created', async () => {
    const harness = await renderApp();
    await importFromMicrosoft(harness);
    await harness.user.click(includeBox('Groceries'));
    await harness.user.click(includeBox('Flagged email'));

    let stopped = false;
    harness.server.beforeHandle = (request) => {
      if (!stopped && request.method === 'POST' && request.path.endsWith('/tasks')) {
        stopped = true;
        fireEvent.click(screen.getByRole('button', { name: 'Stop importing' }));
      }
    };
    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import stopped' });

    const created = harness.server.getTasksSnapshot(listIdByTitle(harness, '🔄 Tasks'));
    expect(created.length).toBeGreaterThan(0);
    expect(created.length).toBeLessThan(5);
  });

  it('cannot be dismissed with Escape while the import is running', async () => {
    const harness = await renderApp();
    await importFromMicrosoft(harness);
    harness.server.fail({
      match: (request) => request.method === 'POST' && request.path.endsWith('/lists'),
      hang: true,
    });
    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importing…' });

    await harness.user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Importing…' })).toBe(dialog);
    expect(within(dialog).getByRole('button', { name: 'Stop importing' })).toBeEnabled();
    expect(within(dialog).getByRole('progressbar')).toBeInTheDocument();
  });

  it('stops with a sign-in message when the Google session expires during the import', async () => {
    const harness = await renderApp();
    await importFromMicrosoft(harness);
    await harness.user.click(includeBox('Groceries'));
    await harness.user.click(includeBox('Flagged email'));
    harness.server.fail({
      match: (request) => request.method === 'POST' && request.path.endsWith('/tasks'),
      status: 401,
      times: 20,
    });

    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import interrupted' });
    expect(
      screen.getByText(/interrupted by repeated errors, or because you need to sign in/),
    ).toBeVisible();
    expect(screen.getByText(/could not be created or confirmed/)).toBeVisible();
  });
});

describe('import from an export file', () => {
  const chooseFile = async (harness: AppHarness, file: File) => {
    await openImport(harness);
    await harness.user.click(screen.getByRole('radio', { name: 'An AltToDo export file' }));
    await harness.user.upload(screen.getByLabelText('Export file'), file);
  };

  const exportedFile = async (harness: AppHarness, downloads: Downloads): Promise<File> => {
    await openDialog(harness, 'Export', 'Export your tasks');
    await harness.user.click(screen.getByRole('button', { name: 'Download JSON' }));
    await harness.user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return jsonFile(await (downloads.blobs[0] as Blob).text());
  };

  it('imports an export into new lists without contacting Microsoft', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp();
    const file = await exportedFile(harness, downloads);
    const before = harness.server.getListsSnapshot().length;

    await chooseFile(harness, file);
    await screen.findByRole('dialog', { name: 'Review before importing' });
    expect(screen.getByText(/^Lists: 4 · Tasks and subtasks: \d+$/)).toBeInTheDocument();
    expect(await axe(document.body)).toHaveNoViolations();
    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import finished' });

    expect(harness.server.getListsSnapshot()).toHaveLength(before + 4);
    expect(harness.graph.requests).toHaveLength(0);
    expect(harness.microsoft.sessions.every((session) => session.disposed)).toBe(true);
    const copy = harness.server
      .getListsSnapshot()
      .find((list) => list.title === 'My Tasks (imported)');
    expect(copy).toBeDefined();
    expect(sortedTitles(harness, copy?.id ?? '')).toEqual(
      sortedTitles(harness, 'list-main').filter((title) => title !== ''),
    );
  });

  it('warns about duplicates in an existing list and can skip them', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp();
    const file = await exportedFile(harness, downloads);
    const before = harness.server.getTasksSnapshot('list-main').length;

    await chooseFile(harness, file);
    await screen.findByRole('dialog', { name: 'Review before importing' });
    for (const other of ['Home', 'עבודה', 'Проекты']) await harness.user.click(includeBox(other));
    const card = includeBox('My Tasks').closest('li') as HTMLElement;
    await harness.user.selectOptions(
      within(card).getByRole('combobox', { name: 'Destination' }),
      'Existing list: My Tasks',
    );
    expect(
      await screen.findByText(
        /already exist in their destination lists|already exists in its destination list/,
      ),
    ).toBeVisible();
    await harness.user.click(
      screen.getByRole('checkbox', {
        name: 'Skip tasks that already exist in the destination list',
      }),
    );

    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import finished' });
    expect(screen.getByText('Lists created: 0 · Tasks created: 0')).toBeInTheDocument();
    expect(harness.server.getTasksSnapshot('list-main')).toHaveLength(before);
  });

  it('lets lists that already exist in Google Tasks be unticked in one go', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp();
    const file = await exportedFile(harness, downloads);
    const before = harness.server.getListsSnapshot().length;

    await chooseFile(harness, file);
    await screen.findByRole('dialog', { name: 'Review before importing' });
    expect(screen.getByText('Already in Google Tasks as “Home”.')).toBeVisible();
    const untick = () => screen.getByRole('button', { name: /^Untick lists already in Google/ });
    expect(untick()).toHaveTextContent('(4)');

    // A list the user deliberately sends to an existing list is left alone.
    const card = includeBox('My Tasks').closest('li') as HTMLElement;
    await harness.user.selectOptions(
      within(card).getByRole('combobox', { name: 'Destination' }),
      'Existing list: My Tasks',
    );
    expect(untick()).toHaveTextContent('(3)');
    await harness.user.click(untick());

    expect(includeBox('My Tasks')).toBeChecked();
    for (const other of ['Home', 'עבודה', 'Проекты']) expect(includeBox(other)).not.toBeChecked();
    expect(untick()).toBeDisabled();

    await harness.user.click(includeBox('Home'));
    expect(untick()).toBeEnabled();
    expect(untick()).toHaveTextContent('(1)');
    await harness.user.click(includeBox('Home'));
    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import finished' });
    expect(harness.server.getListsSnapshot()).toHaveLength(before);
  });

  it('cannot start once every list has been unticked', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp();
    const file = await exportedFile(harness, downloads);

    await chooseFile(harness, file);
    await screen.findByRole('dialog', { name: 'Review before importing' });
    await harness.user.click(
      screen.getByRole('button', { name: /^Untick lists already in Google/ }),
    );

    expect(screen.getByRole('button', { name: 'Start import' })).toBeDisabled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('appends to an existing list when duplicates are not skipped', async () => {
    const downloads = captureDownloads();
    const harness = await renderApp();
    const file = await exportedFile(harness, downloads);
    const before = harness.server.getTasksSnapshot('list-main').length;

    await chooseFile(harness, file);
    await screen.findByRole('dialog', { name: 'Review before importing' });
    for (const other of ['Home', 'עבודה', 'Проекты']) await harness.user.click(includeBox(other));
    const card = includeBox('My Tasks').closest('li') as HTMLElement;
    await harness.user.selectOptions(
      within(card).getByRole('combobox', { name: 'Destination' }),
      'Existing list: My Tasks',
    );
    await harness.user.click(screen.getByRole('button', { name: 'Start import' }));
    await screen.findByRole('dialog', { name: 'Import finished' });
    expect(harness.server.getTasksSnapshot('list-main').length).toBeGreaterThan(before);
  });

  it.each([
    ['this is not json', /not valid JSON/],
    ['{"hello":"world"}', /not an AltToDo export file/],
    ['{"format":"alttodo-export","version":99,"lists":[]}', /newer version of AltToDo/],
    ['{"format":"alttodo-export","version":1,"lists":"nope"}', /damaged or incomplete/],
  ] as const)('rejects an unusable file (%s) with a clear message', async (content, message) => {
    const harness = await renderApp();
    await chooseFile(harness, jsonFile(content));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Import tasks' })).toBeInTheDocument();
    expect(harness.server.getListsSnapshot()).toHaveLength(4);
  });

  it.each(['he', 'ru'] as const)(
    'renders the wizard in %s without accessibility violations',
    async (language) => {
      const harness = await renderApp({ language });
      await harness.user.click(within(nav()).getByRole('button', { name: /^(ייבוא|Импорт)/ }));
      await screen.findByRole('dialog');
      expect(await axe(document.body)).toHaveNoViolations();
    },
  );
});
