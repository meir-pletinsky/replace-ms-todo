import { useCallback, useSyncExternalStore } from 'react';
import type { AuthController, AuthState } from '../auth/types';
import type { RepoSnapshot, TaskRepository } from '../data/repository';

export function useAuthState(auth: AuthController): AuthState {
  const subscribe = useCallback((listener: () => void) => auth.subscribe(listener), [auth]);
  const getState = useCallback(() => auth.getState(), [auth]);
  return useSyncExternalStore(subscribe, getState, getState);
}

export function useRepoSnapshot(repo: TaskRepository): RepoSnapshot {
  return useSyncExternalStore(repo.subscribe, repo.getSnapshot, repo.getSnapshot);
}

/** Narrow screens use drawers for navigation and details instead of side panels. */
export const NARROW_QUERY = '(max-width: 899px)';
export const DARK_QUERY = '(prefers-color-scheme: dark)';

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', listener);
      return () => list.removeEventListener('change', listener);
    },
    [query],
  );
  const getSnapshot = useCallback(() => window.matchMedia(query).matches, [query]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
