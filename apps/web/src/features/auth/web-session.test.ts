import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type LoginResponse } from '@smartsite/api-client';
import { WebSession } from './web-session';

const result = (token: string): LoginResponse => ({
  accessToken: token,
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2026-10-15T10:15:00Z',
  refreshTokenExpiresAt: '2026-11-14T10:00:00Z',
  user: {
    id: 'user',
    username: 'worker',
    displayName: 'Worker',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ role: 'WORKER', siteId: 'site' }],
  },
});
afterEach(() => vi.unstubAllGlobals());

describe('Web session ownership', () => {
  it('leaves room for a full refresh cooldown and warms both cameras before expiry', async () => {
    vi.useFakeTimers();
    try {
      const expires = Date.now() + 180_000;
      const refresh = vi
        .fn()
        .mockRejectedValueOnce(new ApiError('http', 'busy', 429))
        .mockResolvedValue(result('new'));
      const session = new WebSession('https://api.example.test', { refresh } as never);
      session.accept({ ...result('old'), accessTokenExpiresAt: new Date(expires).toISOString() });
      const first = vi.fn();
      const second = vi.fn();
      const closeFirst = session.watchViewer('old', first);
      const closeSecond = session.watchViewer('old', second);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(refresh).toHaveBeenCalledOnce();
      expect(first).not.toHaveBeenCalled();
      expect(second).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(refresh).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(29_001);
      expect(session.getSnapshot().token).toBe('new');
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(first).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledOnce();
      closeFirst();
      closeSecond();
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    [5, false, 2],
    [5, true, 1],
    [60, false, 1],
  ] as const)('respects viewer backoff %is with closed=%s', async (seconds, closed, calls) => {
    vi.useFakeTimers();
    try {
      const refresh = vi
        .fn()
        .mockRejectedValueOnce(new ApiError('http', 'limited', 429, undefined, seconds))
        .mockResolvedValue(result('new'));
      const manager = new WebSession('https://api.example.test', { refresh } as never);
      manager.accept({
        ...result('old'),
        accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const warm = vi.fn();
      const stop = manager.watchViewer('old', warm);
      await vi.advanceTimersByTimeAsync(30_001);
      if (closed) stop();
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 2);
      expect(refresh).toHaveBeenCalledOnce();
      expect(manager.getSnapshot().token).toBe('old');
      await vi.advanceTimersByTimeAsync(1000);
      expect(refresh).toHaveBeenCalledTimes(calls);
      expect(warm).toHaveBeenCalledTimes(calls - 1);
      expect(manager.getSnapshot().token).toBe(calls === 2 ? 'new' : 'old');
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
  it('warms a live viewer before publishing a scheduled same-user rotation only', async () => {
    vi.useFakeTimers();
    try {
      const old = {
        ...result('old'),
        accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      const refresh = vi.fn().mockResolvedValueOnce(result('new'));
      const manager = new WebSession('https://api.example.test', { refresh } as never);
      manager.accept(old);
      const warm = vi.fn(async (next: string) => {
        expect(manager.getSnapshot().token).toBe('old');
        expect(next).toBe('new');
      });
      const stop = manager.watchViewer('old', warm);
      await vi.advanceTimersByTimeAsync(55_000);
      expect(warm).toHaveBeenCalledOnce();
      expect(manager.getSnapshot().token).toBe('new');
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
  it('skips viewer preparation if a refresh changes roles or the viewer has closed', async () => {
    vi.useFakeTimers();
    try {
      const old = {
        ...result('old'),
        accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      const refresh = vi
        .fn()
        .mockResolvedValue({ ...result('new'), user: { ...old.user, roleAssignments: [] } });
      const manager = new WebSession('https://api.example.test', { refresh } as never);
      manager.accept(old);
      const warm = vi.fn();
      manager.watchViewer('old', warm)();
      await vi.advanceTimersByTimeAsync(35_000);
      expect(refresh).not.toHaveBeenCalled();
      manager.watchViewer('old', warm);
      await vi.advanceTimersByTimeAsync(24_000);
      expect(warm).not.toHaveBeenCalled();
      expect(manager.getSnapshot().token).toBe('new');
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    { expiresIn: 60000, delay: 650, handover: 650 },
    { expiresIn: 1600, delay: 1500, handover: 700 },
  ])(
    'waits for a slow viewer within the old credential lifetime ($expiresIn ms)',
    async ({ expiresIn, delay, handover }) => {
      vi.useFakeTimers();
      try {
        const manager = new WebSession('https://api.example.test', {
          refresh: async () => result('new'),
        } as never);
        manager.accept({
          ...result('old'),
          accessTokenExpiresAt: new Date(Date.now() + expiresIn).toISOString(),
        });
        const stop = manager.watchViewer(
          'old',
          () => new Promise<void>((resolve) => setTimeout(resolve, delay)),
        );
        await vi.advanceTimersByTimeAsync(expiresIn / 2 + handover - 1);
        expect(manager.getSnapshot().token).toBe('old');
        await vi.advanceTimersByTimeAsync(1);
        expect(manager.getSnapshot().token).toBe('new');
        stop();
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it('does not wait on a stalled camera beyond the handover budget', async () => {
    vi.useFakeTimers();
    try {
      const manager = new WebSession('https://api.example.test', {
        refresh: async () => result('new'),
      } as never);
      manager.accept({
        ...result('old'),
        accessTokenExpiresAt: new Date(Date.now() + 60000).toISOString(),
      });
      const stop = manager.watchViewer('old', () => new Promise<void>(() => {}));
      await vi.advanceTimersByTimeAsync(30999);
      expect(manager.getSnapshot().token).toBe('old');
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.getSnapshot().token).toBe('new');
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
  it('invalidates previous adapters when an explicit access token replaces the session', () => {
    const manager = new WebSession('https://api.example.test', {} as never);
    manager.accept(result('old'));
    const previous = manager.adapter();
    manager.setAccessToken('replacement');
    expect(manager.getSnapshot().token).toBe('replacement');
    expect(() => previous.getAccessToken('old')).toThrow(ApiError);
  });
  it('ignores an old bootstrap rejection after a newer login', async () => {
    vi.stubGlobal('navigator', {});
    let reject!: (error: ApiError) => void;
    const client = {
      refresh: vi.fn(
        () =>
          new Promise<LoginResponse>((_resolve, fail) => {
            reject = fail;
          }),
      ),
      login: vi.fn().mockResolvedValue(result('new-login')),
    };
    const manager = new WebSession('https://api.example.test', client as never);
    const restore = manager.restore();
    const cancelled = expect(restore).rejects.toMatchObject({ code: 'cancelled' });
    await manager.login('worker', 'password');
    reject(new ApiError('http', 'Unauthorized', 401));
    await cancelled;
    expect(manager.getSnapshot().token).toBe('new-login');
  });
  it('shares a refresh and reuses a newer token for delayed 401 responses', async () => {
    let release!: (value: LoginResponse) => void;
    const client = {
      refresh: vi.fn(
        () =>
          new Promise<LoginResponse>((resolve) => {
            release = resolve;
          }),
      ),
    };
    const manager = new WebSession('https://api.example.test', client as never);
    manager.accept(result('old'));
    const adapter = manager.adapter();
    const first = adapter.refreshAccessToken('old');
    const second = adapter.refreshAccessToken('old');
    await vi.waitFor(() => expect(client.refresh).toHaveBeenCalledOnce());
    release(result('new'));
    expect(await first).toBe('new');
    expect(await second).toBe('new');
    expect(await adapter.refreshAccessToken('old')).toBe('new');
    expect(client.refresh).toHaveBeenCalledOnce();
    manager.dispose();
  });

  it('does not resurrect a logged-out session when refresh completes late', async () => {
    let release!: (value: LoginResponse) => void;
    const client = {
      refresh: vi.fn(
        () =>
          new Promise<LoginResponse>((resolve) => {
            release = resolve;
          }),
      ),
      logout: vi.fn(async () => {}),
    };
    const manager = new WebSession('https://api.example.test', client as never);
    manager.accept(result('old'));
    const adapter = manager.adapter();
    const pending = adapter.refreshAccessToken('old');
    const rejected = expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    await vi.waitFor(() => expect(client.refresh).toHaveBeenCalledOnce());
    const logout = manager.logout();
    release(result('new'));
    await logout;
    await rejected;
    expect(manager.getSnapshot().token).toBeNull();
    expect(adapter.signal.aborted).toBe(true);
    manager.dispose();
  });

  it('keeps cookie rotation under the lock until logout can send the rotated cookie', async () => {
    let queue = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, operation: () => Promise<unknown>) => {
          const next = queue.then(operation);
          queue = next.then(
            () => undefined,
            () => undefined,
          );
          return next;
        },
      },
    });
    let release!: () => void;
    let cookie = 'old';
    let aborted = false;
    const client = {
      refresh: vi.fn(
        (_type: string, _token: undefined, options: { signal?: AbortSignal }) =>
          new Promise<LoginResponse>((resolve, reject) => {
            options.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new ApiError('cancelled', 'Aborted'));
            });
            release = () => {
              cookie = 'rotated';
              resolve(result('new'));
            };
          }),
      ),
      logout: vi.fn(async () => {
        expect(cookie).toBe('rotated');
      }),
    };
    const manager = new WebSession('https://api.example.test', client as never);
    manager.accept(result('old'));
    const adapter = manager.adapter();
    const refresh = expect(adapter.refreshAccessToken('old')).rejects.toMatchObject({
      code: 'cancelled',
    });
    await vi.waitFor(() => expect(client.refresh).toHaveBeenCalledOnce());
    const logout = manager.logout();
    expect(adapter.signal.aborted).toBe(true);
    expect(manager.getSnapshot().token).toBeNull();
    expect(aborted).toBe(false);
    expect(client.logout).not.toHaveBeenCalled();
    release();
    await Promise.all([refresh, logout]);
    expect(client.logout).toHaveBeenCalledOnce();
    expect(manager.getSnapshot().token).toBeNull();
  });

  it('retains the session after a temporary refresh error and permits retry', async () => {
    const client = {
      refresh: vi
        .fn()
        .mockRejectedValueOnce(new ApiError('network', 'Offline'))
        .mockResolvedValueOnce(result('new')),
    };
    const manager = new WebSession('https://api.example.test', client as never);
    manager.accept(result('old'));
    await expect(manager.adapter().refreshAccessToken('old')).rejects.toMatchObject({
      code: 'network',
    });
    expect(manager.getSnapshot().token).toBe('old');
    expect(await manager.adapter().refreshAccessToken('old')).toBe('new');
    manager.dispose();
  });

  it('expires only the active session and rejects adapters from a previous account', () => {
    const manager = new WebSession('https://api.example.test', {} as never);
    manager.accept(result('old'));
    const old = manager.adapter();
    manager.clear(false);
    manager.accept({ ...result('other'), user: { ...result('other').user, id: 'other-user' } });
    old.onUnauthorized('old');
    expect(manager.getSnapshot().token).toBe('other');
    expect(() => old.getAccessToken('old')).toThrow(ApiError);
    manager.dispose();
  });

  it('serializes cookie rotation across managers using the browser lock', async () => {
    let queue = Promise.resolve();
    const request = vi.fn((_name: string, operation: () => Promise<unknown>) => {
      const next = queue.then(operation);
      queue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    });
    vi.stubGlobal('navigator', { locks: { request } });
    let release!: (value: LoginResponse) => void;
    const client = {
      refresh: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<LoginResponse>((resolve) => {
              release = resolve;
            }),
        )
        .mockResolvedValueOnce(result('newer')),
    };
    const first = new WebSession('https://api.example.test', client as never);
    const second = new WebSession('https://api.example.test', client as never);
    first.accept(result('old'));
    second.accept(result('old'));
    const one = first.adapter().refreshAccessToken('old');
    const two = second.adapter().refreshAccessToken('old');
    await vi.waitFor(() => expect(client.refresh).toHaveBeenCalledOnce());
    release(result('new'));
    expect(await one).toBe('new');
    expect(await two).toBe('newer');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('keeps local logout effective even when storage and server revocation are unavailable', async () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('Storage denied');
      },
    });
    const client = {
      logout: vi.fn().mockRejectedValue(new ApiError('network', 'offline')),
      refresh: vi.fn(),
    };
    const manager = new WebSession('https://api.example.test', client as never);
    manager.accept(result('old'));
    await expect(manager.logout()).rejects.toMatchObject({ code: 'network' });
    expect(await manager.restore()).toBeNull();
    expect(client.refresh).not.toHaveBeenCalled();
    expect(manager.getSnapshot().logoutUnconfirmed).toBe(true);
  });
});
