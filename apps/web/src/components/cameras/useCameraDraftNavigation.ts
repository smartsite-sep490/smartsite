import { createContext, useContext, useLayoutEffect } from 'react';
import type { Blocker } from 'react-router-dom';
export const Navigation = createContext<{
  setActive: (value: boolean) => void;
  blocker: Blocker;
} | null>(null);
export function useCameraDraftNavigation({ dirty, saving }: { dirty: boolean; saving: boolean }) {
  const navigation = useContext(Navigation);
  const setActive = navigation?.setActive;
  const blocker = navigation?.blocker;
  const protect = dirty || saving;
  useLayoutEffect(() => {
    if (!protect) return;
    setActive?.(true);
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      setActive?.(false);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [setActive, protect]);
  useLayoutEffect(() => {
    // Never replay a blocked click after a save completes.
    if (blocker?.state === 'blocked' && (saving || !dirty)) blocker.reset();
  }, [blocker, saving, dirty]);
  return blocker;
}
