import { expect, test as base, type Page } from '@playwright/test';

const ORIGIN = 'http://localhost:4173';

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

test('reload forgets the session and every piece of UI state', async ({ page }) => {
  await signIn(page);
  await page.getByRole('navigation').getByRole('button', { name: /^Home/ }).click();
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('Fix');
  await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  await page.reload();

  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
});
