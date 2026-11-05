import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { defineConfig } from 'vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {}
  const out = {}
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

function jwtRole(key) {
  try {
    const payload = JSON.parse(Buffer.from(key.split('.')[1] || '', 'base64url').toString('utf8'))
    return payload?.role || ''
  } catch {
    return ''
  }
}

// Local dev already stores the public Supabase values in backend/.env.
// Fill the browser names from there when frontend/.env.local does not.
// Never copy SUPABASE_SERVICE_ROLE_KEY or any other server secret.
function useBackendSupabaseEnv() {
  const frontend = {
    ...readEnvFile(path.join(__dirname, '.env')),
    ...readEnvFile(path.join(__dirname, '.env.local')),
  }
  const backend = {
    ...readEnvFile(path.resolve(__dirname, '../backend/.env')),
    ...readEnvFile(path.resolve(__dirname, '../backend/.env.local')),
  }
  const url = process.env.VITE_SUPABASE_URL || frontend.VITE_SUPABASE_URL
  if (!url && backend.SUPABASE_URL) process.env.VITE_SUPABASE_URL = backend.SUPABASE_URL

  const anon = process.env.VITE_SUPABASE_ANON_KEY || frontend.VITE_SUPABASE_ANON_KEY
  const anonIsPublic = Boolean(anon) && jwtRole(anon) !== 'service_role'
  if (!anonIsPublic && jwtRole(backend.SUPABASE_ANON_KEY) === 'anon') {
    process.env.VITE_SUPABASE_ANON_KEY = backend.SUPABASE_ANON_KEY
  }
}

useBackendSupabaseEnv()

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
  // Reads frontend/.env and frontend/.env.local. Supabase URL and anon key
  // fall back to backend/.env (see useBackendSupabaseEnv).
  envDir: __dirname,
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
