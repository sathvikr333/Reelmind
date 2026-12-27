import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // The same shape as production (vercel.json): /api/* is forwarded to the
    // API with the /api prefix removed. Only used when VITE_API_URL=/api
    // (and the API runs with COOKIE_PATH=/api/auth); the default setup calls
    // http://localhost:8000 directly.
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET ?? 'http://localhost:8000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})
