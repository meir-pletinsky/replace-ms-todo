import '@testing-library/jest-dom/vitest';
import * as axeMatchers from 'vitest-axe/matchers';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, expect } from 'vitest';
import { expectNoViolations, installGuards } from './guards';
import { mswServer } from './msw';

expect.extend(axeMatchers);

// MSW must patch fetch/XHR first so the negative-scope guards wrap (and therefore see) every call.
// Unhandled requests fail the test, so nothing can reach a real network by accident.
mswServer.listen({ onUnhandledFrame: 'error' });
installGuards();

if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }
  if (!('ResizeObserver' in window)) {
    class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
  installModalizerShim();
}

/**
 * Under jsdom, Fluent's focus manager (tabster) marks the focused modal dialog itself
 * aria-hidden a few hundred milliseconds after it opens, which hides it from role queries.
 * Real browsers do not do this (the Playwright smoke test checks that dialogs stay exposed),
 * so the attribute is stripped from dialog surfaces only.
 */
function installModalizerShim(): void {
  new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target as Element;
      if (
        (target.getAttribute('role') === 'dialog' ||
          target.getAttribute('role') === 'alertdialog') &&
        target.hasAttribute('data-tabster') &&
        target.getAttribute('aria-hidden') === 'true'
      ) {
        target.removeAttribute('aria-hidden');
      }
    }
  }).observe(document, { attributes: true, attributeFilter: ['aria-hidden'], subtree: true });
}

afterEach(() => {
  cleanup();
  mswServer.resetHandlers();
  expectNoViolations();
});

afterAll(() => {
  mswServer.close();
});
