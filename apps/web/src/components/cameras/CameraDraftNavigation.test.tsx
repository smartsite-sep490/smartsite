// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Route, RouterProvider, Routes, useNavigate } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import { CameraDraftNavigation } from './CameraDraftNavigation';
import { useCameraDraftNavigation } from './useCameraDraftNavigation';

afterEach(cleanup);

function Editor() {
  const [saving, setSaving] = useState(false);
  const blocker = useCameraDraftNavigation({ dirty: true, saving });
  return (
    <>
      <button onClick={() => setSaving(!saving)}>{saving ? 'Finish save' : 'Save'}</button>
      {blocker?.state === 'blocked' && <button onClick={() => blocker.proceed()}>Discard</button>}
    </>
  );
}
function Shell() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate('/ppe?siteId=A')}>Go to PPE</button>
      <Routes>
        <Route path="/camera-setup" element={<Editor />} />
        <Route path="/ppe" element={<p>Monitoring</p>} />
        <Route path="/login" element={<p>Sign in</p>} />
      </Routes>
    </>
  );
}
function mount() {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <CameraDraftNavigation>
            <Shell />
          </CameraDraftNavigation>
        ),
      },
    ],
    { initialEntries: ['/camera-setup?cameraId=old', '/camera-setup?cameraId=new'] },
  );
  render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
  return router;
}
it('blocks a shell action during save and never replays a stale destination', async () => {
  const router = mount();
  fireEvent.click(screen.getByText('Save'));
  fireEvent.click(screen.getByText('Go to PPE'));
  expect(screen.queryByText('Discard')).toBeNull();
  fireEvent.click(screen.getByText('Finish save'));
  expect(router.state.location.pathname).toBe('/camera-setup');
  expect(screen.queryByText('Discard')).toBeNull();
  fireEvent.click(screen.getByText('Go to PPE'));
  fireEvent.click(await screen.findByText('Discard'));
  expect(await screen.findByText('Monitoring')).toBeTruthy();
  expect(router.state.location.search).toBe('?siteId=A');
  const close = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(close);
  expect(close.defaultPrevented).toBe(false);
});
it('guards browser Back to a different camera and resumes that exact entry', async () => {
  const router = mount();
  await act(async () => {
    await router.navigate(-1);
  });
  expect(router.state.location.search).toBe('?cameraId=new');
  fireEvent.click(await screen.findByText('Discard'));
  await waitFor(() => expect(router.state.location.search).toBe('?cameraId=old'));
});
it('does not obstruct a mandatory sign-in redirect', async () => {
  const router = mount();
  await act(async () => {
    await router.navigate('/login', { replace: true });
  });
  expect(await screen.findByText('Sign in')).toBeTruthy();
});
