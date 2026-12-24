// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthProvider, useRestoreSession } from './auth-session';
import { LoginScreen } from './LoginScreen';

vi.mock('@gsap/react', () => ({ useGSAP: () => {} }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

it('keeps entered credentials and the network error visible when sign-in fails', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'refresh').mockRejectedValue(
    new ApiError('http', 'Unauthorized', 401),
  );
  vi.spyOn(SmartSiteManagementClient.prototype, 'login').mockRejectedValue(
    new ApiError('network', 'Internal host'),
  );
  function Screen() {
    const restore = useRestoreSession('http://localhost:3000');
    return restore.isLoading ? (
      <p>Restoring</p>
    ) : (
      <LoginScreen onBack={vi.fn()} onNavigateToRegister={vi.fn()} />
    );
  }
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={cache}>
      <AuthProvider>
        <Screen />
      </AuthProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Username'), 'worker');
  await user.type(screen.getByLabelText('Password', { exact: true }), 'SyntheticPassword1!');
  await user.click(screen.getByRole('button', { name: 'Sign In' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Could not connect');
  expect((screen.getByLabelText('Username') as HTMLInputElement).value).toBe('worker');
  expect((screen.getByLabelText('Password', { exact: true }) as HTMLInputElement).value).toBe(
    'SyntheticPassword1!',
  );
  cache.clear();
});

function renderLogin() {
  const cache = new QueryClient();
  return render(
    <QueryClientProvider client={cache}>
      <AuthProvider>
        <LoginScreen onBack={vi.fn()} onNavigateToRegister={vi.fn()} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

it.each<[number | undefined, number]>([
  [3, 3],
  [undefined, 60],
])(
  'observes a login retry delay of %s across remounts without auto-retrying',
  async (delay, seconds) => {
    vi.useFakeTimers();
    const login = vi
      .spyOn(SmartSiteManagementClient.prototype, 'login')
      .mockRejectedValueOnce(new ApiError('http', 'rate', 429, undefined, delay))
      .mockRejectedValue(new ApiError('http', 'unauthorized', 401));
    const view = renderLogin();
    const submit = () => screen.getByRole('button', { name: 'Sign In' }) as HTMLButtonElement;
    const form = submit().form!;
    fireEvent.submit(form);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15);
    });
    expect(login).toHaveBeenCalledTimes(1);
    expect(submit().disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain(String(seconds));
    fireEvent.submit(form);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByRole('status').textContent).toContain(String(seconds - 1));
    view.unmount();
    renderLogin();
    expect(submit().disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync((seconds - 1) * 1000);
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect(submit().disabled).toBe(false);
    expect(login).toHaveBeenCalledTimes(1);
    fireEvent.submit(submit().form!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15);
    });
    expect(login).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).toBeTruthy();
  },
);

it('does not issue two login calls for simultaneous submit events', async () => {
  const login = vi
    .spyOn(SmartSiteManagementClient.prototype, 'login')
    .mockRejectedValue(new ApiError('http', 'unauthorized', 401));
  renderLogin();
  const form = (screen.getByRole('button', { name: 'Sign In' }) as HTMLButtonElement).form!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await screen.findByRole('alert');
  expect(login).toHaveBeenCalledTimes(1);
});

it('applies another tab’s deadline without resubmitting or losing typed input', async () => {
  vi.useFakeTimers();
  const login = vi
    .spyOn(SmartSiteManagementClient.prototype, 'login')
    .mockRejectedValue(new ApiError('http', 'unauthorized', 401));
  renderLogin();
  const input = screen.getByLabelText('Username') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'operator' } });
  const key =
    'smartsite:login-retry-at:' + (import.meta.env.VITE_API_URL || 'http://localhost:3000');
  localStorage.setItem(key, String(Date.now() + 2000));
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
  const button = screen.getByRole('button', { name: 'Sign In' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.submit(button.form!);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(button.disabled).toBe(false);
  expect(input.value).toBe('operator');
  expect(login).not.toHaveBeenCalled();
});
