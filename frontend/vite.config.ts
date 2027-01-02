import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Libraries change a few times a year, our own code with every
            // deploy. In files of their own they keep their names, so a
            // returning visitor's browser still has them (cached for a year,
            // vercel.json). index.html preloads all of these side by side, so
            // a first visit waits no longer for it. '$initial' = only what
            // the first page needs, never code of a page opened later.
            { name: 'react', test: /node_modules[\\/](?:react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ },
            { name: 'motion', test: /node_modules[\\/](?:motion|motion-dom|motion-utils|framer-motion)[\\/]/, tags: ['$initial'] },
            // The rest of the first page in one file instead of fifteen tiny ones.
            { name: 'app', tags: ['$initial'] },
          ],
        },
      },
    },
  },
  // Which version an error report comes from. Vercel sets the commit while building.
  define: { 'import.meta.env.VITE_COMMIT': JSON.stringify((process.env.VERCEL_GIT_COMMIT_SHA ?? '').slice(0, 7)) },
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
