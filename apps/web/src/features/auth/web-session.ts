import {
  ApiError,
  SmartSiteManagementClient,
  type LoginResponse,
  type ManagementSession,
} from '@smartsite/api-client';

const REFRESH_TIMEOUT_MS = 15_000;
const DEFAULT_COOLDOWN_SECONDS = 60;
// Reserve both requests, the server backoff and time to prepare the replacement socket.
const VIEWER_RENEWAL_LEAD_MS = 2 * REFRESH_TIMEOUT_MS + DEFAULT_COOLDOWN_SECONDS * 1000 + 2_000;

export class RefreshCooldown extends ApiError {
  constructor(readonly retryAt: number) {
    super(
      'http',
      'Session refresh temporarily limited.',
      429,
      undefined,
      Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)),
    );
  }
}

type Snapshot = {
  token: string | null;
  response: LoginResponse | null;
  epoch: number;
  expired: boolean;
  logoutUnconfirmed: boolean;
  passwordChanged: boolean;
};
const cancelled = () => new ApiError('cancelled', 'Session changed.');

/** Owns only the in-memory credential lifecycle; server data remains in TanStack Query. */
export class WebSession {
  private snapshot: Snapshot = {
    token: null,
    response: null,
    epoch: 0,
    expired: false,
    logoutUnconfirmed: false,
    passwordChanged: false,
  };
  private locallySignedOut = false;
  private listeners = new Set<() => void>();
  private controller = new AbortController();
  private refreshAfter = 0;
  private pendingRefresh?: Promise<LoginResponse>;
  private channel?: BroadcastChannel;
  private readonly name: string;

  constructor(
    apiUrl: string,
    private readonly client = new SmartSiteManagementClient(apiUrl),
  ) {
    this.name = `smartsite:auth:${apiUrl.replace(/\/+$/, '')}`;
  }
  getSnapshot = () => this.snapshot;
  canRestore = () => !this.signedOut();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }
  private signedOut(value?: boolean) {
    if (value !== undefined) this.locallySignedOut = value;
    try {
      if (value === true) localStorage.setItem(`${this.name}:signed-out`, 'true');
      if (value === false) {
        localStorage.removeItem(`${this.name}:signed-out`);
        sessionStorage.removeItem('smartsite:signed-out');
      }
      return (
        this.locallySignedOut ||
        localStorage.getItem(`${this.name}:signed-out`) === 'true' ||
        sessionStorage.getItem('smartsite:signed-out') === 'true'
      );
    } catch {
      return this.locallySignedOut;
    }
  }
  connect() {
    if (typeof BroadcastChannel === 'undefined' || this.channel) return;
    this.channel = new BroadcastChannel(this.name);
    this.channel.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data !== 'signed-out' && event.data !== 'changed') return;
      this.signedOut(event.data === 'signed-out');
      this.clear(false);
    };
  }
  dispose() {
    this.channel?.close();
    this.channel = undefined;
  }
  private lock<T>(operation: () => Promise<T>): Promise<T> {
    if (typeof navigator !== 'undefined' && navigator.locks)
      return navigator.locks.request(this.name, operation);
    return operation();
  }
  clear(expired: boolean) {
    this.viewers.clear();
    this.controller.abort();
    this.controller = new AbortController();
    this.pendingRefresh = undefined;
    this.update({
      token: null,
      response: null,
      epoch: this.snapshot.epoch + 1,
      expired,
      logoutUnconfirmed: false,
      passwordChanged: false,
    });
  }
  dismissExpired() {
    this.update({ expired: false });
  }
  setAccessToken(token: string | null) {
    this.clear(false);
    if (token) {
      this.signedOut(false);
      this.update({ token });
    }
  }
  accept(response: LoginResponse) {
    this.update({ token: response.accessToken, response, expired: false, passwordChanged: false });
  }
  private assertEpoch(epoch: number) {
    if (epoch !== this.snapshot.epoch) throw cancelled();
  }
  async login(username: string, password: string) {
    this.signedOut(true);
    this.clear(false);
    const epoch = this.snapshot.epoch;
    const response = await this.lock(async () => {
      this.assertEpoch(epoch);
      const result = await this.client.login(username, password, 'WEB', {
        timeoutMs: 15_000,
      });
      this.assertEpoch(epoch);
      return result;
    });
    this.signedOut(false);
    this.accept(response);
    this.channel?.postMessage('changed');
    return response;
  }
  async logout() {
    this.signOutLocally();
    const epoch = this.snapshot.epoch;
    try {
      await this.lock(() => this.client.logout('WEB', undefined, { timeoutMs: 15_000 }));
    } catch (error) {
      if (epoch === this.snapshot.epoch) this.update({ logoutUnconfirmed: true });
      throw error;
    }
  }
  signOutLocally(passwordChanged = false) {
    this.signedOut(true);
    this.clear(false);
    if (passwordChanged) this.update({ passwordChanged: true });
    this.channel?.postMessage('signed-out');
  }
  async restore() {
    if (this.snapshot.response) return this.snapshot.response;
    if (this.signedOut()) return null;
    const epoch = this.snapshot.epoch;
    try {
      return await this.refresh();
    } catch (error) {
      this.assertEpoch(epoch);
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        this.signedOut(true);
        this.clear(false);
        return null;
      }
      throw error;
    }
  }
  private async rotateCookie() {
    const key = this.name + ':refresh-after';
    const now = Date.now();
    try {
      const stored = Number(localStorage.getItem(key));
      if (Number.isSafeInteger(stored) && stored > now && stored - now <= 86_400_000)
        this.refreshAfter = Math.max(stored, this.refreshAfter);
    } catch {
      /* Use the in-memory deadline when storage is unavailable. */
    }
    if (this.refreshAfter > now) throw new RefreshCooldown(this.refreshAfter);
    try {
      return await this.client.refresh('WEB', undefined, { timeoutMs: REFRESH_TIMEOUT_MS });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 429) throw error;
      const seconds = error.retryAfterSeconds ?? DEFAULT_COOLDOWN_SECONDS;
      this.refreshAfter = Date.now() + seconds * 1000;
      try {
        localStorage.setItem(key, String(this.refreshAfter));
      } catch {
        /* In-memory only. */
      }
      throw new RefreshCooldown(this.refreshAfter);
    }
  }

  private refresh(): Promise<LoginResponse> {
    return this.refreshSession(false);
  }

  private refreshSession(proactive: boolean): Promise<LoginResponse> {
    if (this.pendingRefresh) return this.pendingRefresh;
    const epoch = this.snapshot.epoch;
    const pending = this.lock(async () => {
      this.assertEpoch(epoch);
      // Cookie rotation must finish under the lock before a queued logout uses the cookie.
      const response = await this.rotateCookie();
      this.assertEpoch(epoch);
      if (this.signedOut()) throw cancelled();
      if (this.snapshot.response && response.user.id !== this.snapshot.response.user.id) {
        this.clear(false);
        throw cancelled();
      }
      if (proactive && this.snapshot.response) {
        const old = this.snapshot.response;
        await this.prepareViewers(old, response);
        this.assertEpoch(epoch);
        if (this.signedOut() || this.snapshot.response !== old) throw cancelled();
      }
      this.accept(response);
      return response;
    });
    this.pendingRefresh = pending;
    void pending.then(
      () => {
        if (this.pendingRefresh === pending) this.pendingRefresh = undefined;
      },
      () => {
        if (this.pendingRefresh === pending) this.pendingRefresh = undefined;
      },
    );
    return pending;
  }

  private viewers = new Set<(next: string, client: SmartSiteManagementClient) => Promise<void>>();

  // Schedule only while a live viewer exists. Multiple cameras share the same refresh lock.
  watchViewer(
    token: string,
    prepare: (next: string, client: SmartSiteManagementClient) => Promise<void>,
  ) {
    const { response, epoch } = this.snapshot;
    const remaining = Date.parse(response?.accessTokenExpiresAt ?? '') - Date.now();
    if (
      !response ||
      response.accessToken !== token ||
      !Number.isFinite(remaining) ||
      remaining < 1500
    )
      return () => {};
    if (!response.user.isActive || response.user.mustChangePassword) return () => {};
    this.viewers.add(prepare);
    const expires = Date.parse(response.accessTokenExpiresAt);
    const renew = (canRetry: boolean) => {
      if (
        this.snapshot.epoch !== epoch ||
        this.snapshot.token !== token ||
        !this.viewers.has(prepare) ||
        Date.now() >= expires
      )
        return;
      void this.refreshSession(true).catch((error: unknown) => {
        if (this.snapshot.epoch !== epoch || this.snapshot.token !== token) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          this.adapter(epoch).onUnauthorized(token);
          return;
        }
        // One retry within the original credential's lifetime. The refresh lock
        // rechecks the shared deadline in case another tab extended it.
        if (canRetry && error instanceof RefreshCooldown && this.viewers.has(prepare)) {
          const delay = Math.max(0, error.retryAt - Date.now()) + 250;
          if (Date.now() + delay + 1500 < expires) timer = setTimeout(() => renew(false), delay);
        }
      });
    };
    let timer = setTimeout(
      () => renew(true),
      Math.max(remaining - VIEWER_RENEWAL_LEAD_MS, remaining * 0.5),
    );
    return () => {
      clearTimeout(timer);
      this.viewers.delete(prepare);
    };
  }

  private async prepareViewers(old: LoginResponse, next: LoginResponse) {
    // Never delay revocation, an account change or the expiry of the original credential.
    // Allow a slow authenticated first frame on proactive rotation only. Keep the
    // old pixel TTL unchanged and release the cookie lock within one second.
    const budget = Math.min(1000, Date.parse(old.accessTokenExpiresAt) - Date.now() - 100);
    if (
      !(budget > 0) ||
      !next.user.isActive ||
      next.user.mustChangePassword ||
      JSON.stringify(old.user) !== JSON.stringify(next.user) ||
      !this.viewers.size
    )
      return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(
          Array.from(this.viewers, async (prepare) => prepare(next.accessToken, this.client)),
        ),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, budget);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  adapter(epoch = this.snapshot.epoch): ManagementSession {
    return {
      signal: this.controller.signal,
      getAccessToken: () => {
        this.assertEpoch(epoch);
        if (!this.snapshot.token) throw cancelled();
        return this.snapshot.token;
      },
      refreshAccessToken: async (failedToken) => {
        this.assertEpoch(epoch);
        if (this.snapshot.token && failedToken !== this.snapshot.token) return this.snapshot.token;
        return (await this.refresh()).accessToken;
      },
      onUnauthorized: (failedToken) => {
        if (epoch !== this.snapshot.epoch || failedToken !== this.snapshot.token) return;
        this.signedOut(true);
        this.clear(true);
        this.channel?.postMessage('signed-out');
      },
    };
  }
}
