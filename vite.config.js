import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const SEARCH_PORT = 5191; // the meaning-search and Ask server

// Starts the local meaning-search server (Python) with the dev server and stops it with it.
function meaningSearch() {
  return {
    name: 'meaning-search',
    configureServer(server) {
      const script = fileURLToPath(new URL('./scripts/semantic_server.py', import.meta.url));
      const child = spawn('python', [script, '--port', String(SEARCH_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
      const log = (data) => server.config.logger.info(`[meaning search] ${String(data).trim()}`);
      child.stdout.on('data', log);
      child.stderr.on('data', log);
      child.on('error', () => server.config.logger.warn('[meaning search] could not start Python; meaning search is off.'));
      const stop = () => child.kill();
      process.once('exit', stop);
      server.httpServer?.once('close', stop);
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: './',
  publicDir: mode === 'netlify' ? false : 'public',
  plugins: [meaningSearch()],
  server: {
    host: 'localhost',
    port: 5190,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${SEARCH_PORT}` },
  },
  build: {
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      input: [
        fileURLToPath(new URL('./index.html', import.meta.url)),
        fileURLToPath(new URL('./explore.html', import.meta.url)),
      ],
    },
  },
}));
