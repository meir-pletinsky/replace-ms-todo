import { webDarkTheme, webLightTheme } from '@fluentui/react-components';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { renderApp, type AppHarness } from '../test/renderApp';
import type { FakeEnvironment } from '../fake';
import { IMPORTED_ICON_COLOR } from './importedColor';

const MARKER = '🔄';

const withImportedList = ({ server }: FakeEnvironment): void => {
  server.addList(`${MARKER} Groceries`, { id: 'list-groceries' });
};

const nav = (): HTMLElement => screen.getByRole('navigation', { hidden: true });

const liveText = (): string =>
  screen
    .getAllByRole('status', { hidden: true })
    .map((region) => region.textContent ?? '')
    .join(' ')
    .replaceAll('\u200B', '');

const listActions = async (harness: AppHarness, list: string, item: string): Promise<void> => {
  await harness.user.click(screen.getByRole('button', { name: `Actions for “${list}”` }));
  await harness.user.click(await screen.findByRole('menuitem', { name: item }));
};

const serverTitle = (harness: AppHarness, id: string): string | undefined =>
  harness.server.getListsSnapshot().find((list) => list.id === id)?.title;

const channel = (value: number): number => {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => {
  const n = Number.parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('lists imported from Microsoft To Do', () => {
  it('never shows the marker, yet flags the list for sighted and screen-reader users', async () => {
    const harness = await renderApp({ prepare: withImportedList });
    const sidebar = nav();
    const entry = await within(sidebar).findByRole('button', { name: /^Groceries/ });

    expect(within(sidebar).getByText('Groceries')).toBeInTheDocument();
    expect(entry).toHaveAccessibleName(/Imported from Microsoft To Do/);
    const icon = entry.querySelector('[data-imported="true"]');
    expect(icon).toHaveAttribute('title', 'Imported from Microsoft To Do');
    expect(within(sidebar).getAllByText('Imported from Microsoft To Do')).toHaveLength(1);
    expect(nav().querySelectorAll('[data-imported]')).toHaveLength(1);

    await harness.user.click(entry);
    await screen.findByRole('heading', { level: 1, name: 'Groceries' });
    await harness.user.click(screen.getByRole('button', { name: 'Actions for “Groceries”' }));
    expect(await screen.findByRole('menuitem', { name: 'Remove imported mark' })).toBeVisible();
    await harness.user.keyboard('{Escape}');

    const everything = [
      document.body.textContent ?? '',
      ...[...document.querySelectorAll('[title], [aria-label]')].flatMap((element) => [
        element.getAttribute('title') ?? '',
        element.getAttribute('aria-label') ?? '',
      ]),
    ].join('\n');
    expect(everything).not.toContain(MARKER);
    expect(serverTitle(harness, 'list-groceries')).toBe(`${MARKER} Groceries`);
  });

  it('shows plain lists without the imported icon, label or toggle text', async () => {
    const harness = await renderApp();
    await screen.findByRole('button', { name: /^Home/ });
    expect(nav().querySelectorAll('[data-imported]')).toHaveLength(0);
    expect(within(nav()).queryByText('Imported from Microsoft To Do')).not.toBeInTheDocument();
    await harness.user.click(screen.getByRole('button', { name: 'Actions for “Home”' }));
    expect(
      await screen.findByRole('menuitem', { name: 'Mark as imported from Microsoft' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('menuitem', { name: 'Remove imported mark' }),
    ).not.toBeInTheDocument();
  });

  it('lets the owner mark and unmark a list from its menu, writing the title first', async () => {
    const harness = await renderApp();
    await screen.findByRole('button', { name: /^Home/ });

    await listActions(harness, 'Home', 'Mark as imported from Microsoft');
    await waitFor(() => expect(serverTitle(harness, 'list-home')).toBe(`${MARKER} Home`));
    await waitFor(() =>
      expect(within(nav()).getByRole('button', { name: /^Home/ })).toHaveAccessibleName(
        /Imported from Microsoft To Do/,
      ),
    );
    await waitFor(() =>
      expect(liveText()).toContain('“Home” marked as imported from Microsoft To Do.'),
    );
    expect(nav().textContent).not.toContain(MARKER);

    await listActions(harness, 'Home', 'Remove imported mark');
    await waitFor(() => expect(serverTitle(harness, 'list-home')).toBe('Home'));
    await waitFor(() => expect(nav().querySelectorAll('[data-imported]')).toHaveLength(0));
    await waitFor(() => expect(liveText()).toContain('Imported mark removed from “Home”.'));
  });

  it('keeps the marker when the list is renamed', async () => {
    const harness = await renderApp({ prepare: withImportedList });
    await screen.findByRole('button', { name: /^Groceries/ });

    await listActions(harness, 'Groceries', 'Rename list');
    const input = await screen.findByRole('textbox', { name: 'List name' });
    expect(input).toHaveValue('Groceries');
    await harness.user.clear(input);
    await harness.user.type(input, 'Shopping{Enter}');

    await waitFor(() => expect(serverTitle(harness, 'list-groceries')).toBe(`${MARKER} Shopping`));
    expect(await within(nav()).findByText('Shopping')).toBeInTheDocument();
    expect(nav().querySelectorAll('[data-imported]')).toHaveLength(1);
  });

  it('creates new lists without the marker, even when the typed name starts with it', async () => {
    const harness = await renderApp();
    await screen.findByRole('button', { name: /^Home/ });
    await harness.user.click(screen.getByRole('button', { name: 'New list' }));
    await harness.user.type(
      await screen.findByRole('textbox', { name: 'List name' }),
      `${MARKER} Errands{Enter}`,
    );
    expect(await within(nav()).findByText('Errands')).toBeInTheDocument();
    expect(harness.server.getListsSnapshot().map((list) => list.title)).toContain('Errands');
    expect(nav().querySelectorAll('[data-imported]')).toHaveLength(0);
  });

  it('offers imported lists by their plain names when moving a task', async () => {
    const harness = await renderApp({ prepare: withImportedList });
    await harness.user.click(within(nav()).getByRole('button', { name: /^Home/ }));
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    const [first] = [...document.querySelectorAll('li[data-task-id] button')]
      .map((button) => button.getAttribute('aria-label'))
      .filter((label): label is string => /^Open details for “/.test(label ?? ''));
    const title = first?.replace(/^Open details for “/, '').replace(/”$/, '') ?? '';
    await harness.user.click(screen.getByRole('button', { name: `Move “${title}”` }));
    await harness.user.click(await screen.findByRole('menuitem', { name: 'Move to list' }));
    expect(await screen.findByRole('menuitem', { name: 'Groceries' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: new RegExp(MARKER) })).not.toBeInTheDocument();
  });

  it('works in Hebrew and Russian with translated labels', async () => {
    for (const language of ['he', 'ru'] as const) {
      const harness = await renderApp({ prepare: withImportedList, language });
      const icon = await waitFor(() => {
        const found = nav().querySelector('[data-imported="true"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      expect(icon.getAttribute('title')).toMatch(/\S/);
      expect(icon.getAttribute('title')).not.toBe('Imported from Microsoft To Do');
      expect(nav().textContent).not.toContain(MARKER);
      harness.unmount();
    }
  });

  it('has no accessibility violations with imported lists and their menu', async () => {
    const harness = await renderApp({ prepare: withImportedList });
    await screen.findByRole('button', { name: /^Groceries/ });
    expect(await axe(harness.container)).toHaveNoViolations();
    await harness.user.click(screen.getByRole('button', { name: 'Actions for “Groceries”' }));
    await screen.findByRole('menuitem', { name: 'Remove imported mark' });
    // The menu opens in a portal outside the page landmarks, which axe's region rule flags for any
    // Fluent popover; every other rule still applies.
    expect(
      await axe(document.body, { rules: { region: { enabled: false } } }),
    ).toHaveNoViolations();
  });
});

describe('imported list icon colour', () => {
  const themes = [
    ['light', webLightTheme, IMPORTED_ICON_COLOR.light],
    ['dark', webDarkTheme, IMPORTED_ICON_COLOR.dark],
  ] as const;

  it('is close to the Microsoft To Do blue in light mode', () => {
    expect(IMPORTED_ICON_COLOR.light).toBe('#2564CF');
  });

  it.each(themes)(
    'has at least 3:1 contrast on every %s surface the icon can sit on',
    (_n, theme, colour) => {
      const surfaces = [
        theme.colorNeutralBackground1,
        theme.colorNeutralBackground1Hover,
        theme.colorNeutralBackground1Pressed,
        theme.colorNeutralBackground1Selected,
        theme.colorSubtleBackgroundHover,
        theme.colorSubtleBackgroundSelected,
        theme.colorNeutralBackground2,
        theme.colorNeutralBackground3,
      ].filter((value) => /^#[0-9a-f]{6}$/i.test(value));
      expect(surfaces.length).toBeGreaterThan(0);
      for (const surface of surfaces) {
        expect(contrast(colour, surface), `${colour} on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    },
  );
});
