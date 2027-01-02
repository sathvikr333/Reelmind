import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Kept apart from vite.config.ts so the production build never loads Vitest.
export default defineConfig({
  plugins: [react()],
  envDir: false, // tests never read .env files: the API address is fixed below
  test: {
    environment: 'jsdom',
    env: { VITE_API_URL: 'http://api.test' },
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: true, // so tests can read tokens.css
    testTimeout: 15_000, // a busy computer is slow, not wrong
    restoreMocks: true,
    unstubGlobals: true,
  },
})
