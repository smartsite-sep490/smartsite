import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function apiConnectionHint(): Plugin {
  let origin: string | undefined;
  return {
    name: 'smartsite-api-preconnect',
    apply: 'build',
    configResolved(config) {
      const api = config.env.VITE_API_URL;
      if (api && URL.canParse(api) && new URL(api).protocol === 'https:') {
        origin = new URL(api).origin;
      }
    },
    transformIndexHtml() {
      // Session restoration uses credentialed requests, so use the same connection pool.
      return origin
        ? [
            {
              tag: 'link',
              attrs: { rel: 'preconnect', href: origin, crossorigin: 'use-credentials' },
              injectTo: 'head-prepend',
            },
          ]
        : [];
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), apiConnectionHint()],
  server: { port: 5173, strictPort: true },
});
