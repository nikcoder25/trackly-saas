import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts'],
    environment: 'node',
    globals: false,
    setupFiles: ['tests/setup-email-guard.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'next/font/google': path.resolve(__dirname, 'tests/mocks/next-font-google.ts'),
      'next/font/local': path.resolve(__dirname, 'tests/mocks/next-font-local.ts'),
    },
  },
});
