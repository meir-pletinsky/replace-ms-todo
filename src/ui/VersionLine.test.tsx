import { act, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { BUILD_INFO, type BuildInfo } from '../buildInfo';
import { I18nProvider, type LanguageCode } from '../i18n';
import { renderApp } from '../test/renderApp';
import { VersionLine } from './VersionLine';

const SHA = '1a65c61d3f4b5a6978c0d1e2f3a4b5c6d7e8f901';
const real: BuildInfo = {
  shortSha: '1a65c61',
  fullSha: SHA,
  builtAt: '2026-12-12T16:33:00.000Z',
  commitUrl: `https://github.com/meir-pletinsky/replace-ms-todo/commit/${SHA}`,
};
const dev: BuildInfo = { ...real, shortSha: 'dev', fullSha: 'dev', commitUrl: '' };

const renderLine = (info: BuildInfo, language: LanguageCode = 'en') =>
  render(
    <I18nProvider initialLanguage={language}>
      <VersionLine info={info} />
    </I18nProvider>,
  );

describe('VersionLine', () => {
  it('links the hash to the commit and isolates the digits from the surrounding text', async () => {
    const { container } = renderLine(real, 'he');
    const line = screen.getByTestId('version-line');
    expect(line.textContent).toContain('גרסה');
    expect(line).toHaveAttribute('title', expect.stringContaining(SHA));
    expect(line).toHaveAttribute('title', expect.stringContaining(real.builtAt));

    const link = within(line).getByRole('link', { name: '1a65c61' });
    expect(link).toHaveAttribute('href', real.commitUrl);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    const isolated = [...line.querySelectorAll('bdi')];
    expect(isolated).toHaveLength(2);
    expect(isolated.map((element) => element.getAttribute('dir'))).toEqual(['ltr', 'ltr']);
    expect(isolated[0]?.textContent).toBe('1a65c61');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows a dev build as plain text with no link', () => {
    renderLine(dev);
    const line = screen.getByTestId('version-line');
    expect(line.textContent).toMatch(/^Version dev · built /);
    expect(within(line).queryByRole('link')).toBeNull();
  });

  it('omits the time instead of showing garbage when the build time is invalid', () => {
    renderLine({ ...real, builtAt: 'garbage' });
    expect(screen.getByTestId('version-line').textContent).toBe('Version 1a65c61');
  });

  it('makes no network request', () => {
    const calls: unknown[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = ((...args: unknown[]) => {
      calls.push(args);
      return Promise.reject(new Error('unexpected request'));
    }) as typeof fetch;
    try {
      renderLine(real);
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toEqual([]);
  });
});

describe('version line placement', () => {
  it('is on the sign-in card before sign-in', async () => {
    const harness = await renderApp({ signedOut: true });
    await screen.findByRole('heading', { level: 1, name: 'AltToDo' });
    const line = screen.getByTestId('version-line');
    expect(line.textContent).toContain(`Version ${BUILD_INFO.shortSha}`);
    expect(harness.container.contains(line)).toBe(true);
    expect(within(harness.container).queryByRole('navigation')).toBeNull();
    expect(await axe(harness.container)).toHaveNoViolations();
  });

  it('is at the end of the sidebar footer after sign-in and is gone from the sign-in card', async () => {
    const harness = await renderApp({ signedOut: true });
    await screen.findByRole('heading', { level: 1, name: 'AltToDo' });
    await act(() => harness.auth.signIn());
    const sidebar = await screen.findByRole('navigation');
    const line = within(sidebar).getByTestId('version-line');
    expect(screen.getAllByTestId('version-line')).toHaveLength(1);
    const footer = line.parentElement as HTMLElement;
    expect(footer.lastElementChild).toBe(line);
    expect(within(footer).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });
});
