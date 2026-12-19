import { expect, test as base, type Page } from '@playwright/test';
import { E2E_REPOSITORY, E2E_SHA } from './constants';

const ORIGIN = 'http://localhost:4173';
const SHORT_SHA = E2E_SHA.slice(0, 7);
const COMMIT_URL = `https://github.com/${E2E_REPOSITORY}/commit/${E2E_SHA}`;

// Every test runs against the in-memory fake backend; nothing may leave the page's own origin and
// the Content-Security-Policy must never block anything the app needs.
const test = base.extend<{ guard: undefined }>({
  guard: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('request', (request) => {
        if (!request.url().startsWith(ORIGIN) && !request.url().startsWith('data:')) {
          problems.push(`external request: ${request.url()}`);
        }
      });
      page.on('console', (message) => {
        if (/content security policy/i.test(message.text())) problems.push(message.text());
      });
      page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

async function signIn(page: Page): Promise<void> {
  await page.goto('./');
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
  await expect(page.getByText('Buy groceries')).toBeVisible();
}

const rowTitles = (page: Page): Promise<string[]> =>
  page
    .locator('li[data-task-id]')
    .getByRole('button', { name: /^Open details/ })
    .allInnerTexts();

test('shows a sign-in screen first and no tasks until signed in', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1, name: 'AltToDo' })).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.getByText('Buy groceries')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test('shows the build version on the sign-in card and at the end of the sidebar', async ({
  page,
}) => {
  await page.goto('./');
  const line = page.getByTestId('version-line');
  await expect(line).toHaveText(
    new RegExp(`^Version ${SHORT_SHA} · built \\d{2}/\\d{2}/\\d{4}, \\d{2}:\\d{2}\\s?(AM|PM)$`),
  );
  await expect(line).toHaveAttribute('title', new RegExp(`${E2E_SHA}.*\\d{4}-\\d{2}-\\d{2}T`));
  const link = line.getByRole('link', { name: SHORT_SHA });
  await expect(link).toHaveAttribute('href', COMMIT_URL);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
  await expect(line).toContainText('גרסה');
  await expect(line.locator('bdi[dir="ltr"]')).toHaveCount(2);
  await page.getByRole('combobox', { name: 'שפה' }).selectOption('en');

  await signIn(page);
  const sidebarLine = page.getByRole('navigation').getByTestId('version-line');
  await expect(sidebarLine).toContainText(`Version ${SHORT_SHA}`);
  await expect(page.getByTestId('version-line')).toHaveCount(1);

  // Reachable by scrolling a short sidebar, and clear of the About button above it.
  await page.setViewportSize({ width: 1200, height: 360 });
  await sidebarLine.scrollIntoViewIfNeeded();
  await expect(sidebarLine).toBeInViewport();
  const about = await page
    .getByRole('navigation')
    .getByRole('button', { name: 'About' })
    .boundingBox();
  const box = await sidebarLine.boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(about!.y + about!.height - 1);
});

test('keeps the build version in the navigation drawer on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('./');
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const line = page.getByRole('navigation').getByTestId('version-line');
  await line.scrollIntoViewIfNeeded();
  await expect(line).toBeVisible();
  await expect(line).toContainText(`Version ${SHORT_SHA}`);
});

test('serves the logo icons from the site root with the right content types', async ({ page }) => {
  const expected: Record<string, RegExp> = {
    '.svg': /^image\/svg\+xml/,
    '.ico': /^image\/(x-icon|vnd\.microsoft\.icon)/,
    '.png': /^image\/png/,
  };
  for (const path of ['./', 'privacy.html']) {
    await page.goto(path);
    const hrefs = await page
      .locator('head link[rel="icon"], head link[rel="apple-touch-icon"]')
      .evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href));
    expect(hrefs.map((href) => new URL(href).pathname)).toEqual([
      '/favicon.svg',
      '/favicon.ico',
      '/apple-touch-icon.png',
    ]);
    for (const href of hrefs) {
      const response = await page.request.get(href);
      expect(response.status(), href).toBe(200);
      const extension = href.slice(href.lastIndexOf('.'));
      expect(response.headers()['content-type'], href).toMatch(expected[extension]!);
      expect((await response.body()).length, href).toBeGreaterThan(100);
    }
  }
});

test('fills the whole window on the sign-in screen and in the app', async ({ page }) => {
  const filled = () =>
    page.evaluate(
      () => document.getElementById('root')!.getBoundingClientRect().height === innerHeight,
    );
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1, name: 'AltToDo' })).toBeVisible();
  expect(await filled()).toBe(true);

  await signIn(page);
  expect(await filled()).toBe(true);
  const nav = await page.getByRole('navigation').boundingBox();
  expect(nav!.y + nav!.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);
});

test('keeps every list action reachable and shortens long list names with an ellipsis', async ({
  page,
}) => {
  await signIn(page);
  const nav = page.getByRole('navigation');
  const longName = '🍽️ Cleaners+ Shopping list with a very long name that cannot possibly fit';
  for (const name of [longName, 'Short', 'Another list', 'One more', 'And one more', 'Last one']) {
    await nav.getByRole('button', { name: 'New list', exact: true }).click();
    await page.getByRole('textbox', { name: 'List name' }).fill(name);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(
      nav.getByRole('button', { name: new RegExp(`^${name.slice(0, 5)}`) }),
    ).toBeVisible();
  }

  const geometry = await nav.evaluate((element) => {
    const navBox = element.getBoundingClientRect();
    const rows = [...element.querySelectorAll('li')].filter((row) =>
      row.querySelector('button[aria-label^="Actions for"]'),
    );
    return {
      scrolls: element.scrollWidth > element.clientWidth,
      rows: rows.map((row) => {
        const more = row
          .querySelector('button[aria-label^="Actions for"]')!
          .getBoundingClientRect();
        const label = row.querySelector('bdi')!.parentElement!;
        const count = label.nextElementSibling!.getBoundingClientRect();
        return {
          text: row.querySelector('bdi')!.textContent,
          moreVisible: more.right <= navBox.right && more.width > 0,
          truncated: label.scrollWidth > label.clientWidth,
          ellipsis: getComputedStyle(label).textOverflow === 'ellipsis',
          gap: count.left - label.getBoundingClientRect().right,
        };
      }),
    };
  });

  expect(geometry.scrolls).toBe(false);
  expect(geometry.rows.length).toBeGreaterThanOrEqual(10);
  for (const row of geometry.rows) {
    expect(row.moreVisible, `${row.text}: actions button is visible`).toBe(true);
    expect(row.gap, `${row.text}: space before the task count`).toBeGreaterThanOrEqual(6);
  }
  const long = geometry.rows.find((row) => row.text === longName);
  expect(long?.truncated).toBe(true);
  expect(long?.ellipsis).toBe(true);
});

test('marks a list as imported from the ⋯ menu without ever showing the marker', async ({
  page,
}) => {
  await signIn(page);
  const nav = page.getByRole('navigation');
  await nav.getByRole('button', { name: 'Actions for “Home”' }).click();
  await page.getByRole('menuitem', { name: 'Mark as imported from Microsoft' }).click();

  const imported = nav.locator('[data-imported="true"]');
  await expect(imported).toHaveCount(1);
  await expect(imported).toHaveAttribute('title', 'Imported from Microsoft To Do');
  await expect(nav.getByText('Imported from Microsoft To Do', { exact: true })).toBeAttached();
  await expect(nav.getByRole('button', { name: /^Home/ })).toBeVisible();
  await expect(page.getByRole('navigation')).not.toContainText('🔄');

  await nav.getByRole('button', { name: 'Actions for “Home”' }).click();
  await page.getByRole('menuitem', { name: 'Remove imported mark' }).click();
  await expect(imported).toHaveCount(0);
});

test('creates, stars, completes and reorders a task', async ({ page }) => {
  await signIn(page);
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^My Tasks/ })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'My Tasks' })).toBeVisible();

  const title = 'Write the smoke test';
  await page.getByRole('textbox', { name: 'Add a task' }).fill(title);
  await page.getByRole('textbox', { name: 'Add a task' }).press('Enter');
  await expect(page.getByRole('button', { name: `Open details for “${title}”` })).toBeVisible();

  await page.getByRole('button', { name: `Mark “${title}” as important` }).click();
  await expect(
    page.getByRole('button', { name: `Remove importance from “${title}”` }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: `Open details for “⭐ ${title}”` })).toHaveCount(0);

  const before = await rowTitles(page);
  const index = before.indexOf(title);
  expect(index).toBeGreaterThanOrEqual(0);
  const direction = index === 0 ? 'Move down' : 'Move up';
  await page.getByRole('button', { name: `Move “${title}”` }).click();
  await page.getByRole('menuitem', { name: direction }).click();
  await expect
    .poll(async () => (await rowTitles(page)).indexOf(title))
    .toBe(index + (direction === 'Move down' ? 1 : -1));

  await page.getByRole('checkbox', { name: `Mark “${title}” as completed` }).click();
  await expect(page.getByRole('checkbox', { name: `Mark “${title}” as completed` })).toHaveCount(0);
  await page.getByRole('button', { name: /^Completed/, expanded: false }).click();
  await expect(
    page.getByRole('checkbox', { name: `Mark “${title}” as not completed` }),
  ).toBeVisible();
});

test('opens dialogs that are exposed to assistive technology', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'About and limitations' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Read the privacy notice' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('previews a Microsoft import without writing anything before confirmation', async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole('navigation').getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Import tasks' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with Microsoft' }).click();
  const review = page.getByRole('dialog', { name: 'Review before importing' });
  await expect(review).toBeVisible();
  await expect(review.getByRole('checkbox', { name: 'Import “Tasks”' })).toBeChecked();
  await expect(review.getByRole('button', { name: 'Start import' })).toBeEnabled();
  await review.getByRole('button', { name: 'Cancel' }).click();
  await expect(review).toHaveCount(0);
});

test('downloads JSON and CSV exports under the Content-Security-Policy', async ({ page }) => {
  await signIn(page);
  await page.getByRole('navigation').getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export your tasks' });
  await expect(dialog).toBeVisible();

  const [json] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download JSON' }).click(),
  ]);
  expect(json.suggestedFilename()).toMatch(/^alttodo-export-\d{4}-\d{2}-\d{2}\.json$/);
  const stream = await json.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString('utf8')).toContain('Buy groceries');

  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  expect(csv.suggestedFilename()).toMatch(/\.csv$/);
});

const storedKeys = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].sort());

test('reload keeps the Google session but forgets every piece of UI state', async ({ page }) => {
  await signIn(page);
  await page.getByRole('navigation').getByRole('button', { name: /^Home/ }).click();
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('Fix');
  await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  await page.reload();

  // Still signed in, with no prompt, but the page is back to its defaults.
  await expect(page.getByRole('navigation')).toBeVisible();
  await expect(page.getByText('Buy groceries')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');

  // Exactly the two documented sign-in items; the token is never exposed in the DOM or URL.
  expect(await storedKeys(page)).toEqual(['alttodo.google.hint', 'alttodo.google.token']);
  const token = await page.evaluate(
    () =>
      (
        JSON.parse(sessionStorage.getItem('alttodo.google.token') ?? '{}') as {
          accessToken: string;
        }
      ).accessToken,
  );
  expect(token).toBeTruthy();
  expect(await page.content()).not.toContain(token);
  expect(page.url()).not.toContain(token);
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
});

test('a new tab offers Continue as and signs in with one click', async ({ page, context }) => {
  await signIn(page);

  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on('console', (message) => {
    if (/content security policy/i.test(message.text())) problems.push(message.text());
  });
  tab.on('pageerror', (error) => problems.push(error.message));
  await tab.goto('./');

  // The email hint is shared across tabs; the session token is not.
  expect(await storedKeys(tab)).toEqual(['alttodo.google.hint']);
  const continueAs = tab.getByRole('button', { name: /Continue as .*demo@example\.test/ });
  await expect(continueAs).toBeVisible();
  await expect(tab.getByRole('button', { name: 'Use a different account' })).toBeVisible();
  await expect(tab.getByRole('button', { name: 'Sign in with Google' })).toHaveCount(0);

  await continueAs.click();
  await expect(tab.getByText('Buy groceries')).toBeVisible();
  expect(await storedKeys(tab)).toEqual(['alttodo.google.hint', 'alttodo.google.token']);
  expect(problems).toEqual([]);
});

test('sign out removes both stored items, so a reload shows the plain sign-in', async ({
  page,
}) => {
  await signIn(page);
  expect(await storedKeys(page)).toEqual(['alttodo.google.hint', 'alttodo.google.token']);

  await page.getByRole('navigation').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  expect(await storedKeys(page)).toEqual([]);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Continue as/ })).toHaveCount(0);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  expect(await storedKeys(page)).toEqual([]);
});
