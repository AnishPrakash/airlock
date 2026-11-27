import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// One build serves two targets:
//  - dist/ deployed to Firebase Hosting as a web app
//  - dist/ loaded unpacked in chrome://extensions as a side-panel extension
//    (manifest.json + icons are copied from public/)
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        background: resolve(__dirname, 'src/extension/background.ts'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
