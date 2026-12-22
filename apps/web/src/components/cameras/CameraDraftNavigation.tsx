import { useCallback, useRef, type ReactNode } from 'react';
import { useBlocker, type BlockerFunction } from 'react-router-dom';
import { Navigation } from './useCameraDraftNavigation';

// Mounted inside the data router. Only the editor holding a draft activates the guard.
export function CameraDraftNavigation({ children }: { children: ReactNode }) {
  const active = useRef(false);
  const setActive = useCallback((value: boolean) => {
    active.current = value;
  }, []);
  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation, historyAction }) => {
      if (!active.current || nextLocation.pathname === '/login') return false;
      if (nextLocation.pathname !== currentLocation.pathname) return true;
      // The editor already guards its own selection changes and replaces query parameters.
      return historyAction !== 'REPLACE' && nextLocation.search !== currentLocation.search;
    },
    [],
  );
  const blocker = useBlocker(shouldBlock);
  return <Navigation.Provider value={{ setActive, blocker }}>{children}</Navigation.Provider>;
}
