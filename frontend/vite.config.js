import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { defineConfig } from 'vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function sentryPlugin() {
  if (!process.env.SENTRY_AUTH_TOKEN) return null
  return sentryVitePlugin({
    org: process.env.SENTRY_ORG,
    project: process.env.SENTRY_PROJECT,
    authToken: process.env.SENTRY_AUTH_TOKEN,
    telemetry: false,
    release: {
      name: process.env.VITE_SENTRY_RELEASE || process.env.AWS_COMMIT_ID,
    },
  })
}

export default defineConfig({
  plugins: [react(), tailwindcss(), sentryPlugin()].filter(Boolean),
  // .env and .env.local stay at the repo root.
  envDir: path.resolve(__dirname, '..'),
  build: {
    sourcemap: 'hidden',
  },
  server: {
    // The FastAPI backend (npm run backend:dev) serves /api in development.
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET || 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
