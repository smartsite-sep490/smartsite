import { useEffect, useState } from 'react';

// The login endpoint has a one-minute throttle window. Share only its deadline,
// never credentials or the username. Refresh throttling has its own lifecycle.
const loginWindowSeconds = 60;

function readDeadline(key: string) {
  try {
    const value = Number(localStorage.getItem(key));
    const now = Date.now();
    if (value > now && value <= now + loginWindowSeconds * 1000) return value;
  } catch {
    // Storage may be disabled.
  }
  return 0;
}

export function useLoginCooldown(apiUrl: string) {
  const key = 'smartsite:login-retry-at:' + apiUrl;
  const [deadline, setDeadline] = useState(() => readDeadline(key));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== key) return;
      setNow(Date.now());
      setDeadline((current) => Math.max(current, readDeadline(key)));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);

  useEffect(() => {
    if (!deadline) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= deadline) setDeadline(0);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);

  function pause(seconds = loginWindowSeconds) {
    const time = Date.now();
    const until = Math.max(readDeadline(key), time + Math.max(1, seconds) * 1000);
    setNow(time);
    setDeadline(until);
    try {
      localStorage.setItem(key, String(until));
    } catch {
      // Keep the current screen protected even without persistent storage.
    }
  }
  return { remaining: Math.max(0, Math.ceil((deadline - now) / 1000)), pause };
}
