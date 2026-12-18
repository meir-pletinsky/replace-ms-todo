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
}

afterEach(() => {
  cleanup();
  mswServer.resetHandlers();
  expectNoViolations();
});

afterAll(() => {
  mswServer.close();
});
