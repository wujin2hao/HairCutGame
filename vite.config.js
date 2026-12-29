import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { watch: { ignored: ['**/.claude/**', '**/*.clip'] } },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
