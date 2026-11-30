import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY

export const isConfigured = Boolean(url && key)
export const BUCKET = 'datasets'

/** The app's main client. It holds the signed-in user's session. */
export const supabase = isConfigured
  ? createClient(url, key, { auth: { flowType: 'pkce', detectSessionInUrl: true } })
  : null

/**
 * A separate, session-less client for share links. It always runs as the
 * `anon` role and sends the share token in the `x-share-token` header, which
 * the RLS policy on `public.datasets` checks (see README / migration).
 */
export function createShareClient(token) {
  return createClient(url, key, {
    global: { headers: { 'x-share-token': token } },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'scatter-share-link',
    },
  })
}
