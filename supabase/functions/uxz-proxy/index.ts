import { streamCompletion } from '../_shared/streamCompletion.ts';
// Supabase Edge Function: uxz-proxy
// Serves authenticated users on Cloudflare Pages / static deployments with:
// - JWT + approval verification via Supabase Auth & uxz_profiles
// - AES-256-GCM encrypted API key vault (uxz_server_secrets) + Deno.env secret fallback
// - SSE streaming proxy for Chat, Rewrite, Translate, Analyze, Alternatives
// - Live Web Search proxy (Tavily, LangSearch, Brave, Serper, Exa, SearXNG) with SSRF protection
// - Admin endpoints for team key management, approvals, and invitations

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { searchLangSearch } from '../_shared/langSearch.ts';

type ApiProviderId =
  | 'openrouter'
  | 'anthropic'
  | 'openai'
  | 'mistral'
  | 'deepseek'
  | 'gemini'
  | 'xai'
  | 'requesty'
  | 'huggingface'
  | 'together'
  | 'groq'
  | 'cerebras'
  | 'custom';

type SearchProviderId = 'tavily' | 'brave' | 'serper' | 'exa' | 'langsearch' | 'searxng';

interface ProviderSpec {
  id: ApiProviderId;
  name: string;
  baseUrl: string;
  protocol: 'openai' | 'anthropic';
  defaultModel: string;
  envKey: string;
  optionalKey?: boolean;
}

const PROVIDERS: Record<ApiProviderId, ProviderSpec> = {
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai',
    defaultModel: 'openrouter/free',
    envKey: 'OPENROUTER_API_KEY',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    defaultModel: 'claude-3-5-sonnet-latest',
    envKey: 'ANTHROPIC_API_KEY',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai',
    defaultModel: 'gpt-4o-mini',
    envKey: 'OPENAI_API_KEY',
  },
  mistral: {
    id: 'mistral',
    name: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    protocol: 'openai',
    defaultModel: 'mistral-small-latest',
    envKey: 'MISTRAL_API_KEY',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    protocol: 'openai',
    defaultModel: 'deepseek-chat',
    envKey: 'DEEPSEEK_API_KEY',
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    protocol: 'openai',
    defaultModel: 'gemini-2.5-flash',
    envKey: 'GEMINI_API_KEY',
  },
  xai: {
    id: 'xai',
    name: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    protocol: 'openai',
    defaultModel: 'grok-3-mini-fast',
    envKey: 'XAI_API_KEY',
  },
  requesty: {
    id: 'requesty',
    name: 'Requesty',
    baseUrl: 'https://router.requesty.ai/v1',
    protocol: 'openai',
    defaultModel: 'openai/gpt-4o-mini',
    envKey: 'REQUESTY_API_KEY',
  },
  huggingface: {
    id: 'huggingface',
    name: 'Hugging Face',
    baseUrl: 'https://router.huggingface.co/v1',
    protocol: 'openai',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    envKey: 'HF_TOKEN',
  },
  together: {
    id: 'together',
    name: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    protocol: 'openai',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo-Free',
    envKey: 'TOGETHER_API_KEY',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    protocol: 'openai',
    defaultModel: 'llama-3.3-70b-versatile',
    envKey: 'GROQ_API_KEY',
  },
  cerebras: {
    id: 'cerebras',
    name: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    protocol: 'openai',
    defaultModel: 'llama-3.3-70b',
    envKey: 'CEREBRAS_API_KEY',
  },
  custom: {
    id: 'custom',
    name: 'Custom Endpoint',
    baseUrl: '',
    protocol: 'openai',
    defaultModel: 'llama3.2',
    envKey: 'CUSTOM_API_KEY',
    optionalKey: true,
  },
};

const SEARCH_ENV_KEYS: Record<SearchProviderId, string> = {
  tavily: 'TAVILY_API_KEY',
  brave: 'BRAVE_SEARCH_API_KEY',
  serper: 'SERPER_API_KEY',
  exa: 'EXA_API_KEY',
  langsearch: 'LANGSEARCH_API_KEY',
  searxng: 'SEARXNG_BASE_URL',
};

function isValidProviderId(v: unknown): v is ApiProviderId {
  return typeof v === 'string' && v in PROVIDERS;
}

function isValidSearchProviderId(v: unknown): v is SearchProviderId {
  return typeof v === 'string' && v in SEARCH_ENV_KEYS;
}

function maskKey(key: string): string {
  const t = key.trim();
  if (!t) return '';
  if (t.length <= 12) return `••••${t.slice(-4)}`;
  return `${t.slice(0, 9)}••••${t.slice(-4)}`;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal'
  ) {
    return true;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const parts = h.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) {
    return true;
  }
  return false;
}

function assertSafeHttpsUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Ungültige Endpunkt-URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Eigene Endpunkt-URLs im Team-Modus müssen HTTPS verwenden.');
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new Error('Private oder interne Netzwerk-Adressen sind aus Sicherheitsgründen blockiert.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function resolveCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allowedRaw = (Deno.env.get('ALLOWED_ORIGINS') || '').trim();
  const allowedList = allowedRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let allowOrigin = '';
  if (origin) {
    if (allowedList.length === 0) {
      try {
        const u = new URL(origin);
        if (u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
          allowOrigin = origin;
        }
      } catch {
        // invalid origin
      }
    } else if (allowedList.includes(origin)) {
      allowOrigin = origin;
    }
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    Vary: 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

async function deriveVaultKey(): Promise<CryptoKey> {
  const secret = (Deno.env.get('UXZ_VAULT_SECRET') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  if (!secret || secret.length < 16) {
    throw new Error('UXZ_VAULT_SECRET ist nicht konfiguriert.');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`uxz-vault-v1:${secret}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptSecret(plaintext: string): Promise<string> {
  if (!plaintext) return '';
  const key = await deriveVaultKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  const combined = new Uint8Array(iv.length + cipher.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipher), iv.length);
  return btoa(String.fromCharCode(...combined));
}

async function decryptSecret(encoded: string): Promise<string> {
  if (!encoded) return '';
  const key = await deriveVaultKey();
  const raw = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  if (raw.length <= 12) return '';
  const iv = raw.slice(0, 12);
  const ciphertext = raw.slice(12);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return new TextDecoder().decode(plain);
}

interface SecretRow {
  id: string;
  kind: 'llm' | 'search';
  provider: string;
  encrypted_key: string;
  key_preview: string;
  custom_base_url: string;
  default_model: string;
  updated_at: string;
}

interface TeamSettingsRow {
  allow_self_signup: boolean;
  active_llm_provider: string;
  active_llm_model: string;
  dual_review_enabled: boolean;
  secondary_llm_model: string;
  enforce_zdr: boolean;
  active_search_provider: string;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = resolveCorsHeaders(req);
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceKey) {
    return new Response(JSON.stringify({ error: 'Supabase Edge environment incomplete' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const authHeader = req.headers.get('authorization') || '';
  const jwt = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (!jwt) {
    return new Response(JSON.stringify({ error: 'Anmeldung erforderlich.' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return new Response(JSON.stringify({ error: 'Sitzung abgelaufen oder ungültig.' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const { data: profile } = await admin
    .from('uxz_profiles')
    .select('id, email, display_name, role, approved, created_at')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (!profile) {
    return new Response(JSON.stringify({ error: 'Benutzerprofil nicht gefunden.' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const action = typeof body.action === 'string' ? body.action : '';

  const jsonRes = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  // Allow profile check even before approval
  if (action === 'whoami') {
    return jsonRes({ profile });
  }

  if (!profile.approved) {
    return jsonRes({ error: 'Dein Konto wartet noch auf Freigabe durch einen Administrator.' }, 403);
  }

  const isAdmin = profile.role === 'admin';

  // Helper to resolve secrets + team settings
  const loadVaultAndSettings = async () => {
    const [{ data: secretRows }, { data: settingsRow }] = await Promise.all([
      admin.from('uxz_server_secrets').select('*'),
      admin.from('uxz_team_settings').select('*').eq('id', 1).maybeSingle(),
    ]);
    const secrets = (secretRows || []) as SecretRow[];
    const settings: TeamSettingsRow = settingsRow || {
      allow_self_signup: false,
      active_llm_provider: 'openrouter',
      active_llm_model: 'openrouter/free',
      dual_review_enabled: false,
      secondary_llm_model: 'openrouter/free',
      enforce_zdr: false,
      active_search_provider: 'tavily',
    };
    return { secrets, settings };
  };

  const resolveLlmCredentials = async (
    secrets: SecretRow[],
    provider: ApiProviderId
  ): Promise<{ apiKey: string; baseUrl: string; defaultModel: string; source: 'vault' | 'env' | 'none' }> => {
    const row = secrets.find((r) => r.id === `llm:${provider}`);
    const spec = PROVIDERS[provider];
    let apiKey = '';
    let source: 'vault' | 'env' | 'none' = 'none';
    if (row?.encrypted_key) {
      try {
        apiKey = await decryptSecret(row.encrypted_key);
        if (apiKey) source = 'vault';
      } catch {
        apiKey = '';
      }
    }
    if (!apiKey) {
      const envVal = (Deno.env.get(spec.envKey) || '').trim();
      if (envVal) {
        apiKey = envVal;
        source = 'env';
      }
    }
    const baseUrl =
      provider === 'custom'
        ? row?.custom_base_url || (Deno.env.get('CUSTOM_BASE_URL') || '').trim()
        : spec.baseUrl;
    if (provider === 'custom' && baseUrl && source === 'none') {
      source = 'vault';
    }
    return {
      apiKey,
      baseUrl,
      defaultModel: row?.default_model || spec.defaultModel,
      source,
    };
  };

  const resolveSearchCredentials = async (
    secrets: SecretRow[],
    provider: SearchProviderId
  ): Promise<{ apiKey: string; searxngUrl: string; configured: boolean; source: 'vault' | 'env' | 'none'; preview: string | null }> => {
    const row = secrets.find((r) => r.id === `search:${provider}`);
    let apiKey = '';
    let source: 'vault' | 'env' | 'none' = 'none';
    if (row?.encrypted_key) {
      try {
        apiKey = await decryptSecret(row.encrypted_key);
        if (apiKey) source = 'vault';
      } catch {
        apiKey = '';
      }
    }
    if (provider === 'searxng') {
      const searxngUrl = row?.custom_base_url || (Deno.env.get('SEARXNG_BASE_URL') || '').trim();
      return {
        apiKey,
        searxngUrl,
        configured: Boolean(searxngUrl),
        source: row?.custom_base_url ? 'vault' : Deno.env.get('SEARXNG_BASE_URL') ? 'env' : 'none',
        preview: apiKey ? maskKey(apiKey) : null,
      };
    }
    if (!apiKey) {
      const envVal = (Deno.env.get(SEARCH_ENV_KEYS[provider]) || '').trim();
      if (envVal) {
        apiKey = envVal;
        source = 'env';
      }
    }
    return {
      apiKey,
      searxngUrl: '',
      configured: Boolean(apiKey),
      source,
      preview: apiKey ? maskKey(apiKey) : null,
    };
  };

  try {
    // 1. STATUS
    if (action === 'status') {
      const { secrets, settings } = await loadVaultAndSettings();
      const activeProvider: ApiProviderId = isValidProviderId(settings.active_llm_provider)
        ? settings.active_llm_provider
        : 'openrouter';
      const activeSearch: SearchProviderId = isValidSearchProviderId(settings.active_search_provider)
        ? settings.active_search_provider
        : 'tavily';

      const configuredProviders: ApiProviderId[] = [];
      for (const pid of Object.keys(PROVIDERS) as ApiProviderId[]) {
        const creds = await resolveLlmCredentials(secrets, pid);
        if (pid === 'custom' ? Boolean(creds.baseUrl) : Boolean(creds.apiKey)) {
          configuredProviders.push(pid);
        }
      }
      const configuredSearchProviders: SearchProviderId[] = [];
      for (const spid of Object.keys(SEARCH_ENV_KEYS) as SearchProviderId[]) {
        const screds = await resolveSearchCredentials(secrets, spid);
        if (screds.configured) configuredSearchProviders.push(spid);
      }

      const activeLlmCreds = await resolveLlmCredentials(secrets, activeProvider);
      const activeSearchCreds = await resolveSearchCredentials(secrets, activeSearch);

      return jsonRes({
        configured: activeProvider === 'custom' ? Boolean(activeLlmCreds.baseUrl) : Boolean(activeLlmCreds.apiKey),
        provider: activeProvider,
        customBaseUrl: activeLlmCreds.baseUrl,
        configuredProviders,
        source: activeLlmCreds.source,
        keyPreview: activeLlmCreds.apiKey ? maskKey(activeLlmCreds.apiKey) : null,
        model: settings.active_llm_model || activeLlmCreds.defaultModel,
        dualReviewEnabled: Boolean(settings.dual_review_enabled),
        secondaryModel: settings.secondary_llm_model || settings.active_llm_model || activeLlmCreds.defaultModel,
        enforceZdr: Boolean(settings.enforce_zdr),
        supabaseMode: true,
        teamRole: profile.role,
        paidModelsUnlocked: true,
        paidModelsPasswordConfigured: false,
        keyInfo: null,
        search: {
          configured: activeSearchCreds.configured,
          provider: activeSearch,
          configuredProviders: configuredSearchProviders,
          keyPreview: activeSearchCreds.preview,
          searxngUrl: activeSearchCreds.searxngUrl,
          source: activeSearchCreds.source,
        },
      });
    }

    // 2. ADMIN ENDPOINTS
    if (action.startsWith('admin_')) {
      if (!isAdmin) {
        return jsonRes({ error: 'Nur Administratoren dürfen Team-Einstellungen und API-Keys verwalten.' }, 403);
      }

      if (action === 'admin_state') {
        const { secrets, settings } = await loadVaultAndSettings();
        const { data: members } = await admin
          .from('uxz_profiles')
          .select('id, email, display_name, role, approved, created_at')
          .order('created_at', { ascending: true });

        return jsonRes({
          secrets: secrets.map((s) => ({
            id: s.id,
            kind: s.kind,
            provider: s.provider,
            keyPreview: s.key_preview,
            customBaseUrl: s.custom_base_url,
            defaultModel: s.default_model,
            updatedAt: s.updated_at,
          })),
          settings: {
            allowSelfSignup: settings.allow_self_signup,
            activeLlmProvider: settings.active_llm_provider,
            activeLlmModel: settings.active_llm_model,
            dualReviewEnabled: settings.dual_review_enabled,
            secondaryLlmModel: settings.secondary_llm_model,
            enforceZdr: settings.enforce_zdr,
            activeSearchProvider: settings.active_search_provider,
          },
          members: (members || []).map((m) => ({
            id: m.id,
            email: m.email,
            displayName: m.display_name,
            role: m.role,
            approved: m.approved,
            createdAt: m.created_at,
          })),
        });
      }

      if (action === 'admin_save_secret') {
        const kind = body.kind === 'search' ? 'search' : 'llm';
        const provider = String(body.provider || '');
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        const customBaseUrlRaw = typeof body.customBaseUrl === 'string' ? body.customBaseUrl.trim() : '';
        const defaultModel = typeof body.defaultModel === 'string' ? body.defaultModel.trim() : '';

        if (kind === 'llm' && !isValidProviderId(provider)) {
          return jsonRes({ error: 'Ungültiger KI-Anbieter.' }, 400);
        }
        if (kind === 'search' && !isValidSearchProviderId(provider)) {
          return jsonRes({ error: 'Ungültiger Such-Anbieter.' }, 400);
        }

        let safeBaseUrl = '';
        if (customBaseUrlRaw) {
          safeBaseUrl = assertSafeHttpsUrl(customBaseUrlRaw);
        }

        const secretId = `${kind}:${provider}`;
        const { data: existingRow } = await admin
          .from('uxz_server_secrets')
          .select('*')
          .eq('id', secretId)
          .maybeSingle();

        if (kind === 'search' && provider === 'langsearch' && apiKey) {
          try {
            await searchLangSearch(apiKey, 'test', 1);
          } catch (err) {
            return jsonRes({ error: err instanceof Error ? err.message : 'LangSearch verification failed.' }, 400);
          }
        }
        const encryptedKey = apiKey ? await encryptSecret(apiKey) : existingRow?.encrypted_key || '';
        const keyPreview = apiKey ? maskKey(apiKey) : existingRow?.key_preview || '';
        if (!encryptedKey && provider !== 'custom' && provider !== 'searxng') {
          return jsonRes({ error: 'Bitte gib einen gültigen API-Schlüssel ein.' }, 400);
        }
        if ((provider === 'custom' || provider === 'searxng') && !safeBaseUrl && !existingRow?.custom_base_url) {
          return jsonRes({ error: 'Bitte gib eine gültige HTTPS-URL an.' }, 400);
        }

        const { error: upsertErr } = await admin.from('uxz_server_secrets').upsert({
          id: secretId,
          kind,
          provider,
          encrypted_key: encryptedKey,
          key_preview: keyPreview,
          custom_base_url: safeBaseUrl || existingRow?.custom_base_url || '',
          default_model: defaultModel || existingRow?.default_model || '',
          updated_by: profile.id,
          updated_at: new Date().toISOString(),
        });

        if (upsertErr) return jsonRes({ error: upsertErr.message }, 500);

        if (kind === 'llm') {
          await admin
            .from('uxz_team_settings')
            .update({
              active_llm_provider: provider,
              ...(defaultModel ? { active_llm_model: defaultModel } : {}),
              updated_at: new Date().toISOString(),
            })
            .eq('id', 1);
        } else {
          await admin
            .from('uxz_team_settings')
            .update({
              active_search_provider: provider,
              updated_at: new Date().toISOString(),
            })
            .eq('id', 1);
        }

        return jsonRes({ ok: true });
      }

      if (action === 'admin_delete_secret') {
        const id = typeof body.id === 'string' ? body.id : '';
        if (!/^(llm|search):[a-z0-9_]+$/.test(id)) {
          return jsonRes({ error: 'Ungültige Secret-ID.' }, 400);
        }
        await admin.from('uxz_server_secrets').delete().eq('id', id);
        return jsonRes({ ok: true });
      }

      if (action === 'admin_update_settings') {
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (typeof body.allowSelfSignup === 'boolean') patch.allow_self_signup = body.allowSelfSignup;
        if (isValidProviderId(body.activeLlmProvider)) patch.active_llm_provider = body.activeLlmProvider;
        if (typeof body.activeLlmModel === 'string' && body.activeLlmModel.trim()) {
          patch.active_llm_model = body.activeLlmModel.trim().slice(0, 140);
        }
        if (typeof body.dualReviewEnabled === 'boolean') patch.dual_review_enabled = body.dualReviewEnabled;
        if (typeof body.secondaryLlmModel === 'string' && body.secondaryLlmModel.trim()) {
          patch.secondary_llm_model = body.secondaryLlmModel.trim().slice(0, 140);
        }
        if (typeof body.enforceZdr === 'boolean') patch.enforce_zdr = body.enforceZdr;
        if (isValidSearchProviderId(body.activeSearchProvider)) patch.active_search_provider = body.activeSearchProvider;

        const { error: updErr } = await admin.from('uxz_team_settings').update(patch).eq('id', 1);
        if (updErr) return jsonRes({ error: updErr.message }, 500);
        return jsonRes({ ok: true });
      }

      if (action === 'admin_update_member') {
        const memberId = typeof body.memberId === 'string' ? body.memberId : '';
        if (!memberId) return jsonRes({ error: 'Mitglieds-ID fehlt.' }, 400);
        if (memberId === profile.id && body.approved === false) {
          return jsonRes({ error: 'Du kannst deinen eigenen Admin-Zugang nicht sperren.' }, 400);
        }
        if (memberId === profile.id && body.role === 'member') {
          return jsonRes({ error: 'Du kannst dir selbst nicht die Admin-Rolle entziehen.' }, 400);
        }
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (typeof body.approved === 'boolean') patch.approved = body.approved;
        if (body.role === 'admin' || body.role === 'member') patch.role = body.role;
        const { error: memErr } = await admin.from('uxz_profiles').update(patch).eq('id', memberId);
        if (memErr) return jsonRes({ error: memErr.message }, 500);
        return jsonRes({ ok: true });
      }

      if (action === 'admin_invite_member') {
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (!email || !email.includes('@')) {
          return jsonRes({ error: 'Bitte gib eine gültige E-Mail-Adresse ein.' }, 400);
        }
        const redirectTo = typeof body.redirectTo === 'string' ? body.redirectTo : undefined;
        const { data: invited, error: invErr } = await admin.auth.admin.inviteUserByEmail(email, {
          redirectTo,
        });
        if (invErr) return jsonRes({ error: invErr.message }, 400);
        return jsonRes({ ok: true, userId: invited.user?.id });
      }
    }

    // 3. MODELS LIST
    if (action === 'models') {
      const { secrets, settings } = await loadVaultAndSettings();
      const targetProvider: ApiProviderId = isValidProviderId(body.provider)
        ? body.provider
        : isValidProviderId(settings.active_llm_provider)
          ? settings.active_llm_provider
          : 'openrouter';
      const creds = await resolveLlmCredentials(secrets, targetProvider);
      const spec = PROVIDERS[targetProvider];
      if (!creds.baseUrl && targetProvider === 'custom') {
        return jsonRes({ models: [] });
      }
      if (targetProvider === 'anthropic') {
        return jsonRes({
          models: [
            { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', contextLength: 200000, promptPricePer1M: 3, completionPricePer1M: 15 },
            { id: 'claude-3-5-sonnet-latest', name: 'Claude 3.5 Sonnet', contextLength: 200000, promptPricePer1M: 3, completionPricePer1M: 15 },
            { id: 'claude-3-5-haiku-latest', name: 'Claude 3.5 Haiku', contextLength: 200000, promptPricePer1M: 0.8, completionPricePer1M: 4 },
          ],
        });
      }
      const headers: Record<string, string> = {};
      if (creds.apiKey) headers['Authorization'] = `Bearer ${creds.apiKey}`;
      const upRes = await fetch(`${creds.baseUrl || spec.baseUrl}/models`, { headers });
      if (!upRes.ok) {
        return jsonRes({
          models: [{ id: creds.defaultModel, name: creds.defaultModel, contextLength: 128000, promptPricePer1M: -1, completionPricePer1M: -1 }],
        });
      }
      const raw = (await upRes.json().catch(() => ({ data: [] }))) as {
        data?: Array<{ id?: string; name?: string; context_length?: number; pricing?: { prompt?: string; completion?: string } }>;
      };
      const models = (raw.data || [])
        .filter((m) => typeof m.id === 'string')
        .slice(0, 250)
        .map((m) => ({
          id: m.id!,
          name: m.name || m.id!,
          contextLength: Number(m.context_length) || 128000,
          promptPricePer1M: m.pricing?.prompt !== undefined ? Number(m.pricing.prompt) * 1_000_000 : -1,
          completionPricePer1M: m.pricing?.completion !== undefined ? Number(m.pricing.completion) * 1_000_000 : -1,
        }));
      return jsonRes({ models });
    }

    // 4. WEB SEARCH
    if (action === 'search') {
      const deep = body.deep === true;
      const query = typeof body.query === 'string' ? body.query.trim().slice(0, 600) : '';
      if (!query) return jsonRes({ error: 'Bitte gib eine Suchanfrage ein.' }, 400);
      const maxResults = Math.min(8, Math.max(1, Number(body.maxResults) || 5));
      const { secrets, settings } = await loadVaultAndSettings();
      const targetSearch: SearchProviderId = isValidSearchProviderId(body.provider)
        ? body.provider
        : isValidSearchProviderId(settings.active_search_provider)
          ? settings.active_search_provider
          : 'tavily';
      const creds = await resolveSearchCredentials(secrets, targetSearch);
      if (!creds.configured) {
        return jsonRes({ error: 'Keine Websuche-API im Team-Vault hinterlegt.', code: 'SEARCH_NOT_CONFIGURED' }, 401);
      }

      if (targetSearch === 'langsearch') {
        const sources = await searchLangSearch(creds.apiKey, query, maxResults);
        return jsonRes({ provider: targetSearch, query, sources });
      }

      if (targetSearch === 'tavily') {
        const res = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_key: creds.apiKey, query, max_results: maxResults, search_depth: deep ? 'advanced' : 'basic', include_raw_content: deep }),
        });
        if (!res.ok) return jsonRes({ error: `Tavily HTTP ${res.status}` }, 502);
        const j = (await res.json()) as { results?: Array<{ title?: string; url?: string; raw_content?: string; content?: string }> };
        return jsonRes({
          provider: targetSearch,
          query,
          sources: (j.results || []).filter((r) => r.url).map((r) => ({
            title: (r.title || r.url || '').slice(0, 200),
            url: r.url!,
            pageText: deep && typeof r.raw_content === 'string' ? r.raw_content.slice(0, 30000) : undefined,
            snippet: (r.content || '').replace(/\s+/g, ' ').trim().slice(0, 500),
          })),
        });
      }

      if (targetSearch === 'brave') {
        const u = new URL('https://api.search.brave.com/res/v1/web/search');
        u.searchParams.set('q', query);
        u.searchParams.set('count', String(maxResults));
        const res = await fetch(u.toString(), { headers: { Accept: 'application/json', 'X-Subscription-Token': creds.apiKey } });
        if (!res.ok) return jsonRes({ error: `Brave HTTP ${res.status}` }, 502);
        const j = (await res.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
        return jsonRes({
          provider: targetSearch,
          query,
          sources: (j.web?.results || []).filter((r) => r.url).map((r) => ({
            title: (r.title || r.url || '').slice(0, 200),
            url: r.url!,
            snippet: (r.description || '').replace(/\s+/g, ' ').trim().slice(0, 500),
          })),
        });
      }

      if (targetSearch === 'serper') {
        const res = await fetch('https://google.serper.dev/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-KEY': creds.apiKey },
          body: JSON.stringify({ q: query, num: maxResults }),
        });
        if (!res.ok) return jsonRes({ error: `Serper HTTP ${res.status}` }, 502);
        const j = (await res.json()) as { organic?: Array<{ title?: string; link?: string; snippet?: string }> };
        return jsonRes({
          provider: targetSearch,
          query,
          sources: (j.organic || []).filter((r) => r.link).map((r) => ({
            title: (r.title || r.link || '').slice(0, 200),
            url: r.link!,
            snippet: (r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 500),
          })),
        });
      }

      if (targetSearch === 'exa') {
        const res = await fetch('https://api.exa.ai/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': creds.apiKey },
          body: JSON.stringify({ query, numResults: maxResults, contents: { text: { maxCharacters: deep ? 30000 : 450 } } }),
        });
        if (!res.ok) return jsonRes({ error: `Exa HTTP ${res.status}` }, 502);
        const j = (await res.json()) as { results?: Array<{ title?: string; url?: string; text?: string }> };
        return jsonRes({
          provider: targetSearch,
          query,
          sources: (j.results || []).filter((r) => r.url).map((r) => ({
            title: (r.title || r.url || '').slice(0, 200),
            url: r.url!,
            pageText: deep && typeof r.text === 'string' ? r.text.slice(0, 30000) : undefined,
            snippet: (r.text || '').replace(/\s+/g, ' ').trim().slice(0, 500),
          })),
        });
      }

      // searxng
      const safeSearx = assertSafeHttpsUrl(creds.searxngUrl);
      const su = new URL(`${safeSearx}/search`);
      su.searchParams.set('q', query);
      su.searchParams.set('format', 'json');
      const res = await fetch(su.toString(), {
        headers: creds.apiKey ? { Authorization: `Bearer ${creds.apiKey}` } : undefined,
      });
      if (!res.ok) return jsonRes({ error: `SearXNG HTTP ${res.status}` }, 502);
      const j = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
      return jsonRes({
        provider: targetSearch,
        query,
        sources: (j.results || []).filter((r) => r.url).slice(0, maxResults).map((r) => ({
          title: (r.title || r.url || '').slice(0, 200),
          url: r.url!,
          snippet: (r.content || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        })),
      });
    }

    // 5. LLM COMPLETION / STREAMING (chat, rewrite, translate, analyze, alternatives)
    if (action === 'llm') {
      const { secrets, settings } = await loadVaultAndSettings();
      const targetProvider: ApiProviderId = isValidProviderId(body.provider)
        ? body.provider
        : isValidProviderId(settings.active_llm_provider)
          ? settings.active_llm_provider
          : 'openrouter';
      const spec = PROVIDERS[targetProvider];
      const creds = await resolveLlmCredentials(secrets, targetProvider);
      if (!creds.apiKey && !spec.optionalKey) {
        return jsonRes({ error: `Kein ${spec.name}-API-Key im Team-Vault hinterlegt.` }, 401);
      }

      const model =
        typeof body.model === 'string' && body.model.trim()
          ? body.model.trim()
          : settings.active_llm_model || creds.defaultModel;
      const system = typeof body.system === 'string' ? body.system : '';
      const messages = Array.isArray(body.messages) ? (body.messages as Array<{ role: string; content: string }>) : [];
      const temperature = typeof body.temperature === 'number' ? Math.min(1.5, Math.max(0, body.temperature)) : 0.4;
      const stream = Boolean(body.stream);
      const enforceZdr = Boolean(body.enforceZdr ?? settings.enforce_zdr);
      const allowThinking = Boolean(body.allowThinking);

      let upstream: Response;
      if (spec.protocol === 'anthropic') {
        upstream = await fetch(`${creds.baseUrl}/messages`, {
          method: 'POST',
          headers: {
            'x-api-key': creds.apiKey,
            'anthropic-version': '2023-06-01',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model,
            max_tokens: 8192,
            stream,
            temperature: Math.min(1, temperature),
            system,
            messages: messages.map((m) => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: String(m.content || ''),
            })),
          }),
        });
      } else {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (creds.apiKey) headers['Authorization'] = `Bearer ${creds.apiKey}`;
        if (targetProvider === 'openrouter') {
          headers['X-Title'] = 'üxz Write & Translate';
        }
        const payload: Record<string, unknown> = {
          model,
          stream,
          temperature,
          messages: [
            ...(system ? [{ role: 'system', content: system }] : []),
            ...messages.map((m) => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: String(m.content || ''),
            })),
          ],
        };
        if (targetProvider === 'openrouter' && !allowThinking) {
          payload.reasoning = { effort: 'none', exclude: true };
        }
        if (targetProvider === 'openrouter' && enforceZdr) {
          payload.provider = { zdr: true };
        }
        upstream = await fetch(`${creds.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
      }

      if (!upstream.ok) {
        const errTxt = await upstream.text().catch(() => '');
        return jsonRes({ error: errTxt.slice(0, 300) || `${spec.name} HTTP ${upstream.status}` }, upstream.status >= 400 ? upstream.status : 502);
      }

      if (!stream) {
        const data = await upstream.json();
        return jsonRes(data);
      }

      // Pass through normalized SSE stream ({ delta, reasoningDelta, done })
      const encoder = new TextEncoder();
      const decoder = new TextDecoder('utf-8');
      const bodyStream = new ReadableStream({
        async start(controller) {
          const reader = upstream.body?.getReader();
          if (!reader) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: 'Missing response stream' })}\n\n`));
            controller.close();
            return;
          }
          const completion = streamCompletion();
          let buf = '';
          let inThink = false;
          let tagCarry = '';
          const emitText = (chunk: string) => {
            if (!chunk) return;
            let txt = tagCarry + chunk;
            tagCarry = '';
            while (txt.length > 0) {
              if (!inThink) {
                const open = txt.indexOf('<think>');
                if (open !== -1) {
                  const before = txt.slice(0, open);
                  if (before) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: before })}\n\n`));
                  inThink = true;
                  txt = txt.slice(open + 7);
                  continue;
                }
                const part = txt.lastIndexOf('<');
                if (part !== -1 && '<think>'.startsWith(txt.slice(part))) {
                  const safe = txt.slice(0, part);
                  if (safe) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: safe })}\n\n`));
                  tagCarry = txt.slice(part);
                  break;
                }
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: txt })}\n\n`));
                break;
              } else {
                const close = txt.indexOf('</think>');
                if (close !== -1) {
                  const r = txt.slice(0, close);
                  if (r) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ reasoningDelta: r })}\n\n`));
                  inThink = false;
                  txt = txt.slice(close + 8);
                  continue;
                }
                const part = txt.lastIndexOf('<');
                if (part !== -1 && '</think>'.startsWith(txt.slice(part))) {
                  const safe = txt.slice(0, part);
                  if (safe) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ reasoningDelta: safe })}\n\n`));
                  tagCarry = txt.slice(part);
                  break;
                }
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ reasoningDelta: txt })}\n\n`));
                break;
              }
            }
          };

          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                const dataStr = trimmed.slice(5).trim();
                completion.observe(dataStr);
                if (!dataStr || dataStr === '[DONE]') continue;
                try {
                  const ev = JSON.parse(dataStr) as Record<string, unknown>;
                  if (spec.protocol === 'anthropic') {
                    const deltaObj = ev.delta as { type?: string; text?: string; thinking?: string } | undefined;
                    if (ev.type === 'content_block_delta') {
                      if (deltaObj?.type === 'thinking_delta' && deltaObj.thinking) {
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ reasoningDelta: deltaObj.thinking })}\n\n`));
                      } else if (deltaObj?.text) {
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: deltaObj.text })}\n\n`));
                      }
                    }
                  } else {
                    const choices = ev.choices as Array<{ delta?: { content?: string; reasoning_content?: string; reasoning?: string } }> | undefined;
                    const delta = choices?.[0]?.delta;
                    const r = delta?.reasoning_content || delta?.reasoning;
                    if (typeof r === 'string' && r) {
                      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ reasoningDelta: r })}\n\n`));
                    }
                    if (typeof delta?.content === 'string' && delta.content) {
                      if (allowThinking) {
                        emitText(delta.content);
                      } else {
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: delta.content })}\n\n`));
                      }
                    }
                  }
                } catch {
                  // skip partial/non-JSON frame
                }
              }
            }
            if (tagCarry) {
              const key = inThink ? 'reasoningDelta' : 'delta';
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ [key]: tagCarry })}\n\n`));
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(completion.complete() ? { done: true, model } : { error: 'Incomplete response' })}\n\n`));
            controller.close();
          } catch (err) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : 'Stream error' })}\n\n`)
            );
            controller.close();
          }
        },
      });

      return new Response(bodyStream, {
        headers: {
          ...corsHeaders,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    }

    return jsonRes({ error: 'Unbekannte Aktion.' }, 400);
  } catch (err) {
    return jsonRes({ error: err instanceof Error ? err.message : 'Interner Serverfehler' }, 500);
  }
});
