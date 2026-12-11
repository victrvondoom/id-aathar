import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { offlineShell } from './vite.offline';

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineShell()],
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8787' } },
  build: { target: 'es2022' },
});
