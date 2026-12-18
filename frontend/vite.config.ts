import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Relative paths, so the build also works from a subfolder such as GitHub Pages.
  base: './',
  build: { outDir: 'dist', target: 'es2023' },
  // The policy engine lives next to this folder and is shared with the server.
  server: { port: 8106, host: '127.0.0.1', fs: { allow: ['..'] } },
});
