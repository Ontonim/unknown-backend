import { createClient } from '@supabase/supabase-js';
import { env } from '../config/env';

// Publishable key diye: Auth token verify, Storage, Realtime etc. RLS enforce hoy.
export const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** Supabase Auth service reachable kina check kore (network call). */
export async function pingSupabase(): Promise<{ ok: boolean; ms: number; error?: string }> {
  const start = Date.now();
  try {
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/health`, {
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY },
      signal: AbortSignal.timeout(4000),
    });
    return { ok: res.ok, ms: Date.now() - start, error: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, ms: Date.now() - start, error: (e as Error).message };
  }
}
