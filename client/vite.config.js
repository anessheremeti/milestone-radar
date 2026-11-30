import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    fs: { allow: [root] }, // allow importing ../shared
    // Override with VITE_API_PROXY to point the dev UI at another API instance.
    proxy: { '/api': process.env.VITE_API_PROXY || 'http://localhost:4000' },
  },
});
