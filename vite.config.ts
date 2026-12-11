import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'chrome130' },
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 15000 },
} as any);
