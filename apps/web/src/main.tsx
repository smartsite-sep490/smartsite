import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { CameraDraftNavigation } from './components/cameras/CameraDraftNavigation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './app';
import { AuthProvider } from './features/auth/auth-session';
import { Toaster } from './components/ui/Toaster';
import './styles.css';
import './i18n';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
});

const router = createBrowserRouter([
  {
    path: '*',
    element: (
      <CameraDraftNavigation>
        <App />
        <Toaster />
      </CameraDraftNavigation>
    ),
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);

// Start restoring the camera session even when the font provider is unreachable.
// A dynamically inserted stylesheet does not block the entry module.
const font = document.createElement('link');
font.rel = 'stylesheet';
font.href =
  'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700;800;900&display=swap';
document.head.append(font);
