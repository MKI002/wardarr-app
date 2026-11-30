import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';
import './lib/i18n';
import { ApiError } from './lib/api';
import { router } from './router';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchInterval: 60_000,
      // One quick second try for a server or network error, so a failed page says so
      // within about a second instead of after several attempts of skeleton.
      // One retry for a server error or no answer; an answer that says no (4xx) is final.
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 1,
      retryDelay: 700,
    },
  },
});

async function start() {
  // The public demo answers API calls itself. Only `vite build --mode demo` keeps this branch.
  if (import.meta.env.MODE === 'demo') (await import('./demo/install')).installDemo();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <MotionConfig reducedMotion="user">
          <RouterProvider router={router} context={{ queryClient }} />
        </MotionConfig>
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start();
