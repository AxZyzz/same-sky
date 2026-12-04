import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { host: 'localhost', port: 5190, strictPort: true },
  build: { chunkSizeWarningLimit: 900 },
});
