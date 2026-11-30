// Supabase client for the extension's sync pipeline.
// Kept alongside the Firestore client so either backend can be chosen via
// the `VITE_DB_BACKEND` env var at build time (see popup/index.tsx handleSync).
//
// SAFETY NOTE on the hardcoded `supabaseKey` below:
// This is the project's ANON (public) key — decode the JWT payload and
// you'll see `"role":"anon"`. Supabase anon keys are the equivalent of
// a Firebase Web API key: they're PUBLIC identifiers meant for
// client-side use. Actual access control comes from Row Level Security
// (RLS) policies configured in the Supabase dashboard, NOT from
// hiding the key. See https://supabase.com/docs/guides/api/api-keys
//
// NEVER paste a `service_role` key here — that one IS a secret and
// bypasses RLS. The service_role key belongs in server-side env vars
// only, never in a client bundle.
//
// To override at build time, set VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
// in a local `.env` file.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const viteEnv = (import.meta as { env?: Record<string, string | undefined> })
  .env ?? {}

export const supabaseUrl =
  viteEnv.VITE_SUPABASE_URL || "https://gxxhhxviijgjotogcmhn.supabase.co"
export const supabaseKey =
  viteEnv.VITE_SUPABASE_ANON_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd4eGhoeHZpaWpnam90b2djbWhuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDk4MTQ3MzcsImV4cCI6MjA2NTM5MDczN30.5K61NkogavdyEAPSFbz0g9KkjFc3tDBWHpsPh3YLI7k"

let _client: SupabaseClient | null = null
export function getSupabase(): SupabaseClient {
  if (_client) return _client
  _client = createClient(supabaseUrl, supabaseKey)
  return _client
}

// Legacy named export so files that still do `import { supabase } from ...`
// keep working (lazy — nothing happens until a method is called).
export const supabase = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const client = getSupabase() as unknown as Record<PropertyKey, unknown>
    const value = client[prop]
    return typeof value === 'function' ? (value as Function).bind(client) : value
  },
})
