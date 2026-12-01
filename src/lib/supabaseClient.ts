import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient, SupportedStorage } from '@supabase/supabase-js';
import type {
  AdminSecretSummary,
  ApiProviderId,
  SearchProviderId,
  TeamProfile,
  TeamRole,
  TeamSettings,
} from '../types';

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && /^https?:\/\//i.test(SUPABASE_URL));
}

// Persist PKCE Auth tokens in IndexedDB rather than localStorage/sessionStorage
const AUTH_DB_NAME = 'uxz_auth_db';
const AUTH_STORE = 'kv';

function openAuthDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(AUTH_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AUTH_STORE)) {
        db.createObjectStore(AUTH_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const idbAuthStorage: SupportedStorage = {
  async getItem(key: string): Promise<string | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const db = await openAuthDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(AUTH_STORE, 'readonly');
        const req = tx.objectStore(AUTH_STORE).get(key);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await openAuthDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(AUTH_STORE, 'readwrite');
        tx.objectStore(AUTH_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore storage failure
    }
  },
  async removeItem(key: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await openAuthDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(AUTH_STORE, 'readwrite');
        tx.objectStore(AUTH_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
  },
};

let cachedClient: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    cachedClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: idbAuthStorage,
      },
    });
  }
  return cachedClient;
}

export async function getSupabaseAccessToken(): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session?.access_token ?? null;
}

export async function clearSupabaseLocalAuth(): Promise<void> {
  const client = getSupabaseClient();
  if (client) {
    await client.auth.signOut().catch(() => {});
  }
  if (typeof indexedDB !== 'undefined') {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(AUTH_DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }
}

export function getSupabaseProxyUrl(): string {
  return `${SUPABASE_URL}/functions/v1/uxz-proxy`;
}

export async function invokeSupabaseProxy<T = unknown>(
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ ok: true; data: T } | { ok: false; error: string; status: number; code?: string }> {
  const token = await getSupabaseAccessToken();
  if (!token) {
    return { ok: false, error: 'Nicht angemeldet.', status: 401 };
  }
  try {
    const res = await fetch(getSupabaseProxyUrl(), {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        apikey: SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
    if (!res.ok) {
      return {
        ok: false,
        error: data.error || `Proxy-Anfrage fehlgeschlagen (HTTP ${res.status}).`,
        status: res.status,
        code: data.code,
      };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Netzwerkfehler zum Supabase Proxy.',
      status: 0,
    };
  }
}

export async function streamSupabaseProxy(
  payload: Record<string, unknown>,
  signal: AbortSignal
): Promise<Response> {
  const token = await getSupabaseAccessToken();
  if (!token) {
    throw new Error('Nicht angemeldet.');
  }
  return fetch(getSupabaseProxyUrl(), {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
    },
    body: JSON.stringify(payload),
  });
}

export async function fetchAllowSelfSignup(): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    const { data } = await client
      .from('uxz_team_settings')
      .select('allow_self_signup')
      .eq('id', 1)
      .maybeSingle();
    return Boolean(data?.allow_self_signup);
  } catch {
    return false;
  }
}

export async function fetchTeamProfile(): Promise<TeamProfile | null> {
  const res = await invokeSupabaseProxy<{
    profile: {
      id: string;
      email: string;
      display_name: string;
      role: TeamRole;
      approved: boolean;
      created_at: string;
    };
  }>({ action: 'whoami' });
  if (!res.ok || !res.data.profile) return null;
  const p = res.data.profile;
  return {
    id: p.id,
    email: p.email,
    displayName: p.display_name || p.email.split('@')[0] || 'User',
    role: p.role,
    approved: p.approved,
    createdAt: p.created_at,
  };
}

export interface AdminStateResponse {
  secrets: AdminSecretSummary[];
  settings: TeamSettings;
  members: TeamProfile[];
}

export async function fetchAdminTeamState(): Promise<
  { ok: true; data: AdminStateResponse } | { ok: false; error: string }
> {
  const res = await invokeSupabaseProxy<AdminStateResponse>({ action: 'admin_state' });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, data: res.data };
}

export async function saveAdminTeamSecret(params: {
  kind: 'llm' | 'search';
  provider: ApiProviderId | SearchProviderId;
  apiKey?: string;
  customBaseUrl?: string;
  defaultModel?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await invokeSupabaseProxy({
    action: 'admin_save_secret',
    ...params,
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

export async function deleteAdminTeamSecret(
  id: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await invokeSupabaseProxy({ action: 'admin_delete_secret', id });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

export async function updateAdminTeamSettings(
  patch: Partial<TeamSettings>
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await invokeSupabaseProxy({
    action: 'admin_update_settings',
    ...patch,
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

export async function updateAdminTeamMember(params: {
  memberId: string;
  approved?: boolean;
  role?: TeamRole;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await invokeSupabaseProxy({
    action: 'admin_update_member',
    ...params,
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

export async function inviteTeamMember(
  email: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
  const res = await invokeSupabaseProxy({
    action: 'admin_invite_member',
    email,
    redirectTo,
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}
