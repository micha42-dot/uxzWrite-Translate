import { streamCompletion } from './supabase/functions/_shared/streamCompletion.ts';
import { CHAT_PAGE_SIZE, compareChats } from './src/lib/chatPages.ts';
import { CORRECTION_OUTPUT_INSTRUCTION } from './src/lib/correctedDraft.ts';
import { searchLangSearch } from './supabase/functions/_shared/langSearch.ts';
import { DEFAULT_CHAT_PROMPT, SEARCH_PLAN_PROMPT, parseSearchPlan } from './src/lib/chatContext.ts';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';

import {
  API_PROVIDERS,
  REQUESTY_ALLOWED_HOSTS,
  getProviderDefinition,
  isModelFreeForProvider,
  isValidProviderId,
  normalizeModelsCatalogResponse,
  resolveProviderBaseUrl,
  sanitizeProviderApiKey,
} from './src/lib/providers.ts';
import type { ApiProviderId, ProviderCatalogModel } from './src/lib/providers.ts';
import {
  SEARCH_PROVIDERS,
  getSearchProviderDefinition,
  isValidSearchProviderId,
  normalizeSearxngBaseUrl,
  sanitizeSearchApiKey,
} from './src/lib/searchProviders.ts';
import type { ChatSearchSource, ChatSession, SearchProviderId, SearchStatusInfo } from './src/types.ts';
import {
  LANGUAGE_INSTRUCTIONS,
  STYLE_INSTRUCTIONS,
  TARGET_LANGUAGE_NAMES,
  TRANSLATION_TONE_INSTRUCTIONS,
  buildGlossaryAndRulesPromptBlock,
  buildRewritePrompts,
  buildTranslationPrompts,
  buildTranslationVerificationPrompts,
  buildVerificationPrompts,
} from './src/lib/prompts.ts';
import type { PromptPreferencesInput } from './src/lib/prompts.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const DEFAULT_MODEL = process.env.OPENROUTER_DEFAULT_MODEL || 'openrouter/free';

const DATA_DIR = path.join(__dirname, '.data');
const HISTORY_DIR = path.join(DATA_DIR, 'history');
const PREFS_DIR = path.join(DATA_DIR, 'preferences');
const CHATS_DIR = path.join(DATA_DIR, 'chats');
const VAULT_KEY_PATH = path.join(DATA_DIR, '.vault-key');
const PAID_MODELS_AUTH_PATH = path.join(DATA_DIR, '.paid-models-auth.json');

fs.mkdirSync(HISTORY_DIR, { recursive: true });
fs.mkdirSync(PREFS_DIR, { recursive: true });
fs.mkdirSync(CHATS_DIR, { recursive: true });

function getEncryptionKey(): Buffer {
  const rawSecret = (process.env.SESSION_SECRET || '').trim();
  const isPlaceholder =
    !rawSecret || rawSecret === 'MY_SESSION_SECRET' || rawSecret.startsWith('MY_');
  if (!isPlaceholder && rawSecret.length >= 16) {
    return crypto.scryptSync(rawSecret, 'textschliff-openrouter-vault-v1', 32);
  }
  if (fs.existsSync(VAULT_KEY_PATH)) {
    const raw = fs.readFileSync(VAULT_KEY_PATH, 'utf8').trim();
    if (/^[a-f0-9]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(VAULT_KEY_PATH, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

const ENCRYPTION_KEY = getEncryptionKey();

interface StoredOpenRouterConfig {
  provider?: ApiProviderId;
  customBaseUrl?: string;
  apiKey?: string;
  apiKeys?: Partial<Record<ApiProviderId, string>>;
  model?: string;
  modelsByProvider?: Partial<Record<ApiProviderId, string>>;
  dualReviewEnabled?: boolean;
  secondaryModel?: string;
  secondaryModelsByProvider?: Partial<Record<ApiProviderId, string>>;
  enforceZdr?: boolean;
  paidUnlocked?: boolean;
  searchProvider?: SearchProviderId;
  searchKeys?: Partial<Record<SearchProviderId, string>>;
  searxngUrl?: string;
  keyInfo?: {
    label?: string | null;
    limit?: number | null;
    usage?: number | null;
    isFreeTier?: boolean | null;
  } | null;
  updatedAt?: string;
}

interface CatalogModel {
  id: string;
  name: string;
  contextLength: number;
  promptPricePer1M: number;
  completionPricePer1M: number;
}

interface StoredPaidPasswordFile {
  salt: string;
  hash: string;
  createdAt: string;
}

function readStoredPaidPasswordFile(): StoredPaidPasswordFile | null {
  if (!fs.existsSync(PAID_MODELS_AUTH_PATH)) return null;
  try {
    const raw = fs.readFileSync(PAID_MODELS_AUTH_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredPaidPasswordFile>;
    if (typeof parsed.salt === 'string' && typeof parsed.hash === 'string' && parsed.salt && parsed.hash) {
      return {
        salt: parsed.salt,
        hash: parsed.hash,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function isPaidPasswordConfigured(): boolean {
  const envPass = (process.env.PAID_MODELS_PASSWORD || '').trim();
  const envHash = (process.env.PAID_MODELS_PASSWORD_HASH || '').trim();
  if (envPass.length > 0 || /^[a-f0-9]{64}$/i.test(envHash)) {
    return true;
  }
  return readStoredPaidPasswordFile() !== null;
}

function verifyPaidPassword(candidate: string): boolean {
  const envPass = (process.env.PAID_MODELS_PASSWORD || '').trim();
  if (envPass.length > 0) {
    const expected = crypto.createHash('sha256').update(envPass, 'utf8').digest();
    const actual = crypto.createHash('sha256').update(candidate, 'utf8').digest();
    return crypto.timingSafeEqual(expected, actual);
  }

  const envHash = (process.env.PAID_MODELS_PASSWORD_HASH || '').trim();
  if (/^[a-f0-9]{64}$/i.test(envHash)) {
    const expected = Buffer.from(envHash.toLowerCase(), 'hex');
    const actual = crypto.createHash('sha256').update(candidate, 'utf8').digest();
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  const stored = readStoredPaidPasswordFile();
  if (!stored) return false;
  const expectedBuf = Buffer.from(stored.hash, 'hex');
  const actualBuf = crypto.scryptSync(candidate, stored.salt, expectedBuf.length);
  return expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function initializePaidPassword(password: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const payload: StoredPaidPasswordFile = {
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(PAID_MODELS_AUTH_PATH, JSON.stringify(payload, null, 2), { mode: 0o600, encoding: 'utf8' });
}

interface HistoryEntry {
  id: string;
  sourceText: string;
  refinedText: string;
  sourceLang: string;
  targetLang?: string;
  task?: 'rewrite' | 'translate';
  mode: 'correction' | 'style';
  style: string;
  model: string;
  changes?: Array<{
    id: string;
    before: string;
    after: string;
    refinedStart: number;
    refinedEnd: number;
    category: string;
    reason?: string;
  }>;
  createdAt: string;
}

function compactCookiePayload(payload: StoredOpenRouterConfig, dropMetadata = false): StoredOpenRouterConfig {
  const activeProvider: ApiProviderId = isValidProviderId(payload.provider) ? payload.provider : 'openrouter';
  const apiKeys: Partial<Record<ApiProviderId, string>> = { ...(payload.apiKeys || {}) };
  if (payload.apiKey && !apiKeys.openrouter) {
    apiKeys.openrouter = payload.apiKey;
  }

  const modelsByProvider: Partial<Record<ApiProviderId, string>> = { ...(payload.modelsByProvider || {}) };
  if (payload.model && !modelsByProvider[activeProvider]) {
    modelsByProvider[activeProvider] = payload.model;
  }

  const secondaryModelsByProvider: Partial<Record<ApiProviderId, string>> = {
    ...(payload.secondaryModelsByProvider || {}),
  };
  if (payload.secondaryModel && !secondaryModelsByProvider[activeProvider]) {
    secondaryModelsByProvider[activeProvider] = payload.secondaryModel;
  }

  const compact: StoredOpenRouterConfig = {
    provider: activeProvider,
  };
  if (payload.customBaseUrl) compact.customBaseUrl = payload.customBaseUrl;
  if (Object.keys(apiKeys).length > 0) compact.apiKeys = apiKeys;
  if (Object.keys(modelsByProvider).length > 0) compact.modelsByProvider = modelsByProvider;
  if (payload.dualReviewEnabled) compact.dualReviewEnabled = true;
  if (Object.keys(secondaryModelsByProvider).length > 0) {
    compact.secondaryModelsByProvider = secondaryModelsByProvider;
  }
  if (payload.enforceZdr) compact.enforceZdr = true;
  if (payload.paidUnlocked) compact.paidUnlocked = true;
  if (isValidSearchProviderId(payload.searchProvider)) compact.searchProvider = payload.searchProvider;
  if (payload.searchKeys && Object.keys(payload.searchKeys).length > 0) compact.searchKeys = payload.searchKeys;
  if (payload.searxngUrl) compact.searxngUrl = payload.searxngUrl;
  if (!dropMetadata && payload.keyInfo) compact.keyInfo = payload.keyInfo;
  if (!dropMetadata && payload.updatedAt) compact.updatedAt = payload.updatedAt;
  return compact;
}

function sealCompressedToken(payload: StoredOpenRouterConfig): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const compressed = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `z1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function sealPayload(payload: StoredOpenRouterConfig): string {
  const compact = compactCookiePayload(payload, false);
  let token = sealCompressedToken(compact);
  if (encodeURIComponent(token).length > 3700) {
    token = sealCompressedToken(compactCookiePayload(payload, true));
  }
  return token;
}

function unsealPayload(token: string): StoredOpenRouterConfig | null {
  try {
    const parts = token.split('.');
    if (parts.length === 4 && parts[0] === 'z1') {
      const iv = Buffer.from(parts[1], 'base64url');
      const tag = Buffer.from(parts[2], 'base64url');
      const data = Buffer.from(parts[3], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
      const inflated = zlib.inflateRawSync(decrypted);
      return JSON.parse(inflated.toString('utf8')) as StoredOpenRouterConfig;
    }
    if (parts.length === 3) {
      const iv = Buffer.from(parts[0], 'base64url');
      const tag = Buffer.from(parts[1], 'base64url');
      const data = Buffer.from(parts[2], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
      return JSON.parse(decrypted.toString('utf8')) as StoredOpenRouterConfig;
    }
    return null;
  } catch {
    return null;
  }
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function setSecureCookie(req: Request, res: Response, name: string, value: string, maxAgeSeconds: number) {
  const https = isHttpsRequest(req);
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    attrs.push('Secure', 'Partitioned');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function clearSecureCookie(req: Request, res: Response, name: string) {
  const https = isHttpsRequest(req);
  const attrs = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    attrs.push('Secure', 'Partitioned');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function ensureSessionId(req: Request, res: Response): string {
  const cookies = parseCookies(req);
  const existing = cookies['ts_sid'];
  if (existing && /^[a-f0-9]{32}$/.test(existing)) {
    return existing;
  }
  const sid = crypto.randomBytes(16).toString('hex');
  setSecureCookie(req, res, 'ts_sid', sid, 60 * 60 * 24 * 30);
  return sid;
}

function getEnvApiKeyForProvider(provider: ApiProviderId): string {
  const envMap: Record<ApiProviderId, string[]> = {
    openrouter: ['OPENROUTER_API_KEY'],
    anthropic: ['ANTHROPIC_API_KEY'],
    openai: ['OPENAI_API_KEY'],
    mistral: ['MISTRAL_API_KEY'],
    deepseek: ['DEEPSEEK_API_KEY'],
    gemini: ['GEMINI_API_KEY'],
    groq: ['GROQ_API_KEY'],
    cerebras: ['CEREBRAS_API_KEY'],
    together: ['TOGETHER_API_KEY'],
    huggingface: ['HF_TOKEN', 'HUGGINGFACE_API_KEY'],
    requesty: ['REQUESTY_API_KEY'],
    xai: ['XAI_API_KEY'],
    custom: ['CUSTOM_API_KEY'],
  };
  const placeholders = new Set(['MY_OPENROUTER_API_KEY', 'MY_GEMINI_API_KEY']);
  for (const varName of envMap[provider] || []) {
    const raw = (process.env[varName] || '').trim();
    if (raw && !placeholders.has(raw) && !raw.startsWith('MY_')) {
      return sanitizeProviderApiKey(raw);
    }
  }
  return '';
}

function getSessionApiKeyForProvider(
  parsed: StoredOpenRouterConfig | null,
  provider: ApiProviderId
): string {
  if (!parsed) return '';
  const fromMap = parsed.apiKeys?.[provider];
  if (fromMap) return sanitizeProviderApiKey(fromMap);
  if (provider === 'openrouter' && parsed.apiKey) {
    return sanitizeProviderApiKey(parsed.apiKey);
  }
  return '';
}

function getConfiguredProvidersList(parsed: StoredOpenRouterConfig | null): ApiProviderId[] {
  const result: ApiProviderId[] = [];
  for (const def of API_PROVIDERS) {
    if (getSessionApiKeyForProvider(parsed, def.id) || getEnvApiKeyForProvider(def.id)) {
      result.push(def.id);
    } else if (def.id === 'custom' && parsed?.customBaseUrl) {
      result.push('custom');
    }
  }
  return result;
}

function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 12) {
    return '••••' + trimmed.slice(-4);
  }
  return `${trimmed.slice(0, 9)}••••${trimmed.slice(-4)}`;
}

interface ResolvedProviderAuth {
  provider: ApiProviderId;
  customBaseUrl: string;
  configuredProviders: ApiProviderId[];
  apiKey: string | null;
  configured: boolean;
  source: 'session' | 'env' | 'none';
  model: string;
  dualReviewEnabled: boolean;
  secondaryModel: string;
  enforceZdr: boolean;
  paidUnlocked: boolean;
  keyInfo: StoredOpenRouterConfig['keyInfo'];
}

function resolveOpenRouterAuth(req: Request, providerOverride?: ApiProviderId): ResolvedProviderAuth {
  const cookies = parseCookies(req);
  const sealed = cookies['ts_or_cfg'];
  const parsed = sealed ? unsealPayload(sealed) : null;

  const headerProviderRaw = req.header('x-provider-id');
  const provider: ApiProviderId = providerOverride
    ? providerOverride
    : isValidProviderId(parsed?.provider)
      ? parsed.provider
      : isValidProviderId(headerProviderRaw)
        ? headerProviderRaw
        : 'openrouter';

  const def = getProviderDefinition(provider);
  const customBaseUrlHeader = (req.header('x-custom-base-url') || '').trim();
  const customBaseUrl = resolveProviderBaseUrl(
    provider,
    parsed?.customBaseUrl || customBaseUrlHeader || process.env.CUSTOM_BASE_URL
  );

  const sessionKey = getSessionApiKeyForProvider(parsed, provider);
  const headerKey = sanitizeProviderApiKey(
    req.header('x-provider-key') || (provider === 'openrouter' ? req.header('x-openrouter-key') || '' : '')
  );
  const envKey = getEnvApiKeyForProvider(provider);

  const model =
    parsed?.modelsByProvider?.[provider]?.trim() ||
    (provider === (parsed?.provider || 'openrouter') ? parsed?.model?.trim() : '') ||
    (provider === 'openrouter' ? DEFAULT_MODEL : def.defaultModel);

  const secondaryModel =
    parsed?.secondaryModelsByProvider?.[provider]?.trim() ||
    (provider === (parsed?.provider || 'openrouter') ? parsed?.secondaryModel?.trim() : '') ||
    model;

  const dualReviewEnabled = Boolean(parsed?.dualReviewEnabled);
  const enforceZdr = Boolean(parsed?.enforceZdr);
  const paidUnlocked = Boolean(parsed?.paidUnlocked);
  const configuredProviders = getConfiguredProvidersList(parsed);

  if (sessionKey) {
    return {
      provider,
      customBaseUrl,
      configuredProviders,
      apiKey: sessionKey,
      configured: true,
      source: 'session',
      model,
      dualReviewEnabled,
      secondaryModel,
      enforceZdr,
      paidUnlocked,
      keyInfo: provider === 'openrouter' ? parsed?.keyInfo ?? null : null,
    };
  }

  if (headerKey) {
    return {
      provider,
      customBaseUrl,
      configuredProviders: configuredProviders.includes(provider)
        ? configuredProviders
        : [...configuredProviders, provider],
      apiKey: headerKey,
      configured: true,
      source: 'session',
      model,
      dualReviewEnabled,
      secondaryModel,
      enforceZdr,
      paidUnlocked,
      keyInfo: null,
    };
  }

  if (envKey) {
    return {
      provider,
      customBaseUrl,
      configuredProviders,
      apiKey: envKey,
      configured: true,
      source: 'env',
      model,
      dualReviewEnabled,
      secondaryModel,
      enforceZdr,
      paidUnlocked,
      keyInfo: null,
    };
  }

  if (provider === 'custom') {
    return {
      provider,
      customBaseUrl,
      configuredProviders: configuredProviders.includes('custom')
        ? configuredProviders
        : [...configuredProviders, 'custom'],
      apiKey: null,
      configured: Boolean(customBaseUrl),
      source: parsed?.customBaseUrl || customBaseUrlHeader ? 'session' : 'none',
      model,
      dualReviewEnabled,
      secondaryModel,
      enforceZdr,
      paidUnlocked,
      keyInfo: null,
    };
  }

  return {
    provider,
    customBaseUrl,
    configuredProviders,
    apiKey: null,
    configured: false,
    source: 'none',
    model,
    dualReviewEnabled,
    secondaryModel,
    enforceZdr,
    paidUnlocked,
    keyInfo: null,
  };
}

function getEnvApiKeyForSearchProvider(provider: SearchProviderId): string {
  const envMap: Record<SearchProviderId, string[]> = {
    tavily: ['TAVILY_API_KEY'],
    brave: ['BRAVE_SEARCH_API_KEY'],
    serper: ['SERPER_API_KEY'],
    exa: ['EXA_API_KEY'],
    langsearch: ['LANGSEARCH_API_KEY'],
    searxng: ['SEARXNG_BASE_URL'],
  };
  for (const varName of envMap[provider] || []) {
    const raw = (process.env[varName] || '').trim();
    if (raw && !raw.startsWith('MY_')) {
      return provider === 'searxng' ? normalizeSearxngBaseUrl(raw) : sanitizeSearchApiKey(raw);
    }
  }
  return '';
}

function getConfiguredSearchProvidersList(
  parsed: StoredOpenRouterConfig | null,
  headerProvider?: SearchProviderId,
  headerKey?: string,
  headerSearxngUrl?: string
): SearchProviderId[] {
  const list: SearchProviderId[] = [];
  for (const def of SEARCH_PROVIDERS) {
    if (def.id === 'searxng') {
      const hasUrl = Boolean(
        parsed?.searxngUrl ||
          (headerProvider === 'searxng' && headerSearxngUrl) ||
          getEnvApiKeyForSearchProvider('searxng')
      );
      if (hasUrl) list.push('searxng');
    } else {
      const hasKey = Boolean(
        parsed?.searchKeys?.[def.id] ||
          (headerProvider === def.id && headerKey) ||
          getEnvApiKeyForSearchProvider(def.id)
      );
      if (hasKey) list.push(def.id);
    }
  }
  return list;
}

interface ResolvedSearchAuth {
  provider: SearchProviderId;
  apiKey: string | null;
  searxngUrl: string;
  status: SearchStatusInfo;
}

function resolveSearchAuth(req: Request, providerOverride?: SearchProviderId): ResolvedSearchAuth {
  const cookies = parseCookies(req);
  const sealed = cookies['ts_or_cfg'];
  const parsed = sealed ? unsealPayload(sealed) : null;

  const headerProviderRaw = req.header('x-search-provider');
  const headerProvider = isValidSearchProviderId(headerProviderRaw) ? headerProviderRaw : undefined;

  const provider: SearchProviderId = providerOverride
    ? providerOverride
    : isValidSearchProviderId(parsed?.searchProvider)
      ? parsed.searchProvider
      : headerProvider || 'tavily';

  const headerKey = sanitizeSearchApiKey(req.header('x-search-key') || '');
  const headerSearxngUrl = normalizeSearxngBaseUrl(req.header('x-searxng-url') || '');

  const searxngUrl =
    normalizeSearxngBaseUrl(parsed?.searxngUrl) ||
    headerSearxngUrl ||
    getEnvApiKeyForSearchProvider('searxng');

  const configuredProviders = getConfiguredSearchProvidersList(
    parsed,
    headerProvider,
    headerKey,
    headerSearxngUrl
  );

  if (provider === 'searxng') {
    const sessionOrHeaderKey = sanitizeSearchApiKey(parsed?.searchKeys?.searxng || (headerProvider === 'searxng' ? headerKey : ''));
    const source: SearchStatusInfo['source'] = parsed?.searxngUrl
      ? 'session'
      : headerSearxngUrl
        ? 'session'
        : getEnvApiKeyForSearchProvider('searxng')
          ? 'env'
          : 'none';
    return {
      provider,
      apiKey: sessionOrHeaderKey || null,
      searxngUrl,
      status: {
        provider,
        configured: Boolean(searxngUrl),
        configuredProviders,
        source,
        keyPreview: sessionOrHeaderKey ? maskApiKey(sessionOrHeaderKey) : null,
        searxngUrl,
      },
    };
  }

  const sessionKey = sanitizeSearchApiKey(parsed?.searchKeys?.[provider] || '');
  const fallbackHeaderKey = headerProvider === provider ? headerKey : '';
  const envKey = getEnvApiKeyForSearchProvider(provider);
  const activeKey = sessionKey || fallbackHeaderKey || envKey || '';
  const source: SearchStatusInfo['source'] = sessionKey || fallbackHeaderKey ? 'session' : envKey ? 'env' : 'none';

  return {
    provider,
    apiKey: activeKey || null,
    searxngUrl,
    status: {
      provider,
      configured: Boolean(activeKey),
      configuredProviders,
      source,
      keyPreview: activeKey ? maskApiKey(activeKey) : null,
      searxngUrl,
    },
  };
}

class OutboundUrlError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const METADATA_HOSTNAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'metadata.azure.internal',
]);

const IS_CLOUD_RUNTIME = Boolean(
  process.env.K_SERVICE || process.env.CLOUD_RUN_JOB || process.env.KUBERNETES_SERVICE_HOST
);

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === 'localhost' || normalized === 'localhost.localdomain' || normalized === '127.0.0.1' || normalized === '::1';
}

function isDisallowedIpAddress(ipRaw: string, allowPrivateLan: boolean): boolean {
  const ip = ipRaw.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const kind = net.isIP(ip);
  if (kind === 4) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0 || a === 127) return true; // unspecified / loopback
    if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.169.254
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Cloud Run internal
    if (a >= 224) return true; // multicast & reserved
    if (!allowPrivateLan) {
      if (a === 10) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
    }
    return false;
  }
  if (kind === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      return isDisallowedIpAddress(ip.slice('::ffff:'.length), allowPrivateLan);
    }
    if (ip.startsWith('fe80:') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (ip.startsWith('ff')) return true; // multicast
    if (!allowPrivateLan && (ip.startsWith('fc') || ip.startsWith('fd'))) {
      return true; // unique local address fc00::/7
    }
    return false;
  }
  return true;
}

async function validateAndResolveOutboundBaseUrl(
  provider: ApiProviderId,
  candidateRaw?: string | null
): Promise<string> {
  const def = getProviderDefinition(provider);
  const candidate = (candidateRaw || '').trim().replace(/\/+$/, '');

  if (provider !== 'custom' && provider !== 'requesty') {
    return def.defaultBaseUrl;
  }

  if (!candidate) {
    return def.defaultBaseUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new OutboundUrlError('Ungültige Endpunkt-URL.');
  }

  if (parsed.username || parsed.password) {
    throw new OutboundUrlError('Zugangsdaten in der URL sind aus Sicherheitsgründen nicht erlaubt.');
  }

  const hostLower = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const cleanPath = parsed.pathname.replace(/\/+$/, '');

  if (provider === 'requesty') {
    if (parsed.protocol !== 'https:' || !REQUESTY_ALLOWED_HOSTS.has(hostLower)) {
      throw new OutboundUrlError(
        'Für Requesty sind ausschließlich die offiziellen HTTPS-Endpunkte (router.requesty.ai / router.eu.requesty.ai) erlaubt.'
      );
    }
    return `${parsed.origin}${cleanPath || '/v1'}`;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new OutboundUrlError('Nur http:// oder https:// Endpunkte werden unterstützt.');
  }

  if (METADATA_HOSTNAMES.has(hostLower) || hostLower.endsWith('.internal')) {
    throw new OutboundUrlError('Interne oder Cloud-Metadaten-Endpunkte sind blockiert.');
  }

  const targetPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const isLoopback = isLoopbackHostname(hostLower);
  if (isLoopback) {
    if (IS_CLOUD_RUNTIME) {
      throw new OutboundUrlError('Lokale Loopback-Endpunkte sind im Cloud-Betrieb nicht erreichbar.');
    }
    if (targetPort === String(PORT)) {
      throw new OutboundUrlError('Selbst-Referenz auf den Anwendungs-Port ist nicht erlaubt.');
    }
    return `${parsed.origin}${cleanPath}`;
  }

  if (parsed.protocol !== 'https:' && process.env.ALLOW_INSECURE_CUSTOM_HTTP !== 'true') {
    throw new OutboundUrlError('Externe eigene Endpunkte müssen HTTPS verwenden (HTTP nur lokal über localhost).');
  }

  const allowPrivateLan = process.env.ALLOW_PRIVATE_CUSTOM_URLS === 'true';
  if (net.isIP(hostLower)) {
    if (isDisallowedIpAddress(hostLower, allowPrivateLan)) {
      throw new OutboundUrlError('Private, Link-Local- oder Cloud-Metadaten-IP-Adressen sind blockiert.');
    }
    return `${parsed.origin}${cleanPath}`;
  }

  let resolvedAddresses: Array<{ address: string; family: number }>;
  try {
    resolvedAddresses = await dns.lookup(hostLower, { all: true });
  } catch {
    throw new OutboundUrlError(`Endpunkt-Hostname konnte nicht aufgelöst werden (${hostLower}).`);
  }

  if (resolvedAddresses.length === 0) {
    throw new OutboundUrlError(`Keine IP-Adresse für ${hostLower} gefunden.`);
  }

  for (const entry of resolvedAddresses) {
    if (isDisallowedIpAddress(entry.address, allowPrivateLan)) {
      throw new OutboundUrlError('Der Endpunkt löst auf eine geschützte/interne IP-Adresse auf.');
    }
  }

  return `${parsed.origin}${cleanPath}`;
}

function getHistoryFilePath(sid: string): string {
  if (!/^[a-f0-9]{32}$/.test(sid)) {
    throw new Error('Invalid session identifier');
  }
  return path.join(HISTORY_DIR, `${sid}.json`);
}

function readHistory(sid: string): HistoryEntry[] {
  const filePath = getHistoryFilePath(sid);
  if (!fs.existsSync(filePath)) return [];
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('Invalid history');
  return parsed as HistoryEntry[];
}

function writeHistory(sid: string, entries: HistoryEntry[]) {
  const filePath = getHistoryFilePath(sid);
  const temporary = filePath + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(entries.slice(0, 50)), 'utf8');
  fs.renameSync(temporary, filePath);
}

interface StoredProtectedTerm {
  id: string;
  term: string;
  caseSensitive: boolean;
  enabled: boolean;
}

interface StoredWritingRule {
  id: string;
  title: string;
  instruction: string;
  enabled: boolean;
}

interface StoredWorkspaceSettings {
  additionalSearchProviders?: SearchProviderId[];
  defaultSourceLang: string;
  defaultTargetLang: string;
  enabledLanguages: string[];
  defaultWriteMode: 'correction' | 'style';
  defaultWriteStyle: string;
  defaultTranslationTone: 'neutral' | 'formal' | 'informal';
  defaultInstantMode: boolean;
  defaultChunkingEnabled: boolean;
  typingDebounceMs: number;
  pasteDebounceMs: number;
  chunkMaxChars: number;
  minRequestSpacingMs: number;
  freeModelConcurrency: number;
  paidModelConcurrency: number;
  rateLimitRetries: number;
  skipAnalyzeOnRateLimit: boolean;
}

interface StoredWritingPreferences {
  terms: StoredProtectedTerm[];
  rules: StoredWritingRule[];
  settings: StoredWorkspaceSettings;
}

const DEFAULT_SETTINGS_SERVER: StoredWorkspaceSettings = {
  defaultSourceLang: 'auto',
  defaultTargetLang: 'en-US',
  enabledLanguages: ['de', 'en-US', 'en-GB', 'fr', 'es', 'it', 'nl', 'pt', 'pl', 'tlh'],
  defaultWriteMode: 'style',
  defaultWriteStyle: 'ausgewogen',
  defaultTranslationTone: 'neutral',
  defaultInstantMode: true,
  defaultChunkingEnabled: true,
  typingDebounceMs: 1100,
  pasteDebounceMs: 250,
  chunkMaxChars: 2400,
  minRequestSpacingMs: 450,
  freeModelConcurrency: 1,
  paidModelConcurrency: 2,
  rateLimitRetries: 2,
  skipAnalyzeOnRateLimit: true,
};

const VALID_TARGET_LANGS = new Set(Object.keys(TARGET_LANGUAGE_NAMES));

const DEFAULT_STARTER_RULES_SERVER: StoredWritingRule[] = [
  {
    id: 'rule-dashes',
    title: 'Gedankenstrich-Einschübe erhalten',
    instruction:
      'Textpassagen, die zwischen Gedankenstrichen („– … –“ oder „— … —“) stehen, müssen exakt zwischen Gedankenstrichen bleiben und dürfen niemals in Klammern „(…)“ umgewandelt werden.',
    enabled: false,
  },
  {
    id: 'rule-no-quotes-names',
    title: 'Eigen- & Mediennamen ohne Anführungszeichen',
    instruction:
      'Eigennamen, Produktnamen, Markennamen, Mediennamen, Titel und feststehende Eigenwörter dürfen nicht zusätzlich in Anführungszeichen („…“ / "…") gesetzt werden.',
    enabled: false,
  },
];

function getPreferencesFilePath(sid: string): string {
  if (!/^[a-f0-9]{32}$/.test(sid)) {
    throw new Error('Invalid session identifier');
  }
  return path.join(PREFS_DIR, `${sid}.json`);
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function sanitizeSettings(raw: unknown): StoredWorkspaceSettings {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const enabledLanguages = Array.isArray(s.enabledLanguages)
    ? Array.from(
        new Set(
          s.enabledLanguages.filter(
            (lang): lang is string => typeof lang === 'string' && VALID_TARGET_LANGS.has(lang)
          )
        )
      )
    : [...DEFAULT_SETTINGS_SERVER.enabledLanguages];

  const finalEnabled =
    enabledLanguages.length >= 2 ? enabledLanguages : [...DEFAULT_SETTINGS_SERVER.enabledLanguages];

  const defaultSourceLang =
    typeof s.defaultSourceLang === 'string' &&
    (s.defaultSourceLang === 'auto' || VALID_TARGET_LANGS.has(s.defaultSourceLang))
      ? s.defaultSourceLang
      : DEFAULT_SETTINGS_SERVER.defaultSourceLang;

  const defaultTargetLang =
    typeof s.defaultTargetLang === 'string' && VALID_TARGET_LANGS.has(s.defaultTargetLang)
      ? s.defaultTargetLang
      : finalEnabled[0] || DEFAULT_SETTINGS_SERVER.defaultTargetLang;

  const defaultWriteMode = s.defaultWriteMode === 'correction' ? 'correction' : 'style';
  const defaultWriteStyle =
    typeof s.defaultWriteStyle === 'string' && s.defaultWriteStyle in STYLE_INSTRUCTIONS
      ? s.defaultWriteStyle
      : DEFAULT_SETTINGS_SERVER.defaultWriteStyle;

  const defaultTranslationTone =
    s.defaultTranslationTone === 'formal' || s.defaultTranslationTone === 'informal'
      ? s.defaultTranslationTone
      : 'neutral';

  return {
    defaultSourceLang,
    defaultTargetLang,
    enabledLanguages: finalEnabled,
    additionalSearchProviders: Array.isArray(s.additionalSearchProviders)
      ? [...new Set(s.additionalSearchProviders.filter(isValidSearchProviderId))]
      : [],
    defaultWriteMode,
    defaultWriteStyle,
    defaultTranslationTone,
    defaultInstantMode: s.defaultInstantMode !== false,
    defaultChunkingEnabled: s.defaultChunkingEnabled !== false,
    typingDebounceMs: clampInt(s.typingDebounceMs, DEFAULT_SETTINGS_SERVER.typingDebounceMs, 250, 3000),
    pasteDebounceMs: clampInt(s.pasteDebounceMs, DEFAULT_SETTINGS_SERVER.pasteDebounceMs, 50, 1500),
    chunkMaxChars: clampInt(s.chunkMaxChars, DEFAULT_SETTINGS_SERVER.chunkMaxChars, 600, 6000),
    minRequestSpacingMs: clampInt(s.minRequestSpacingMs, DEFAULT_SETTINGS_SERVER.minRequestSpacingMs, 0, 3000),
    freeModelConcurrency: clampInt(s.freeModelConcurrency, DEFAULT_SETTINGS_SERVER.freeModelConcurrency, 1, 4),
    paidModelConcurrency: clampInt(s.paidModelConcurrency, DEFAULT_SETTINGS_SERVER.paidModelConcurrency, 1, 4),
    rateLimitRetries: clampInt(s.rateLimitRetries, DEFAULT_SETTINGS_SERVER.rateLimitRetries, 0, 4),
    skipAnalyzeOnRateLimit: s.skipAnalyzeOnRateLimit !== false,
  };
}

function sanitizePreferences(raw: unknown): StoredWritingPreferences {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const terms: StoredProtectedTerm[] = Array.isArray(obj.terms)
    ? obj.terms
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          id: typeof item.id === 'string' && item.id.trim() ? item.id.slice(0, 80) : crypto.randomUUID(),
          term: typeof item.term === 'string' ? item.term.trim().slice(0, 120) : '',
          caseSensitive: Boolean(item.caseSensitive),
          enabled: item.enabled !== false,
        }))
        .filter((item) => item.term.length > 0)
        .slice(0, 200)
    : [];

  const rules: StoredWritingRule[] = Array.isArray(obj.rules)
    ? obj.rules
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          id: typeof item.id === 'string' && item.id.trim() ? item.id.slice(0, 80) : crypto.randomUUID(),
          title: typeof item.title === 'string' ? item.title.trim().slice(0, 120) : '',
          instruction: typeof item.instruction === 'string' ? item.instruction.trim().slice(0, 1000) : '',
          enabled: item.enabled !== false,
        }))
        .filter((item) => item.instruction.length > 0)
        .slice(0, 60)
    : DEFAULT_STARTER_RULES_SERVER.map((r) => ({ ...r }));

  return {
    terms,
    rules,
    settings: sanitizeSettings(obj.settings),
  };
}

function readPreferences(sid: string): StoredWritingPreferences {
  const filePath = getPreferencesFilePath(sid);
  if (!fs.existsSync(filePath)) {
    return {
      terms: [],
      rules: DEFAULT_STARTER_RULES_SERVER.map((r) => ({ ...r })),
      settings: { ...DEFAULT_SETTINGS_SERVER, enabledLanguages: [...DEFAULT_SETTINGS_SERVER.enabledLanguages] },
    };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return sanitizePreferences(JSON.parse(raw));
  } catch {
    return {
      terms: [],
      rules: DEFAULT_STARTER_RULES_SERVER.map((r) => ({ ...r })),
      settings: { ...DEFAULT_SETTINGS_SERVER, enabledLanguages: [...DEFAULT_SETTINGS_SERVER.enabledLanguages] },
    };
  }
}

function writePreferences(sid: string, prefs: StoredWritingPreferences): StoredWritingPreferences {
  const sanitized = sanitizePreferences(prefs);
  const filePath = getPreferencesFilePath(sid);
  fs.writeFileSync(filePath, JSON.stringify(sanitized), 'utf8');
  return sanitized;
}

const modelsCacheMap = new Map<string, { fetchedAt: number; data: CatalogModel[] }>();

async function getModelsCatalog(
  providerId: ApiProviderId = 'openrouter',
  apiKey?: string | null,
  customBaseUrl?: string | null
): Promise<CatalogModel[]> {
  const def = getProviderDefinition(providerId);
  const baseUrl = await validateAndResolveOutboundBaseUrl(providerId, customBaseUrl);
  const cacheKey = `${providerId}|${baseUrl}|${apiKey ? 'auth' : 'pub'}`;
  const now = Date.now();
  const cached = modelsCacheMap.get(cacheKey);
  if (cached && now - cached.fetchedAt < 10 * 60 * 1000) {
    return cached.data;
  }

  if (!apiKey && !def.supportsPublicModels && providerId !== 'custom') {
    return def.fallbackModels;
  }

  try {
    const headers: Record<string, string> = {};
    if (providerId === 'anthropic') {
      if (!apiKey) return def.fallbackModels;
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const upstream = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers,
      redirect: providerId === 'custom' ? 'manual' : 'follow',
      signal: AbortSignal.timeout(8000),
    });

    if (!upstream.ok) {
      return def.fallbackModels;
    }

    const json = await upstream.json();
    const normalized: CatalogModel[] = normalizeModelsCatalogResponse(providerId, json);
    const result = normalized.length > 0 ? normalized : def.fallbackModels;
    modelsCacheMap.set(cacheKey, { fetchedAt: now, data: result });
    return result;
  } catch {
    return def.fallbackModels;
  }
}

async function isModelFreeById(
  modelId: string,
  providerId: ApiProviderId = 'openrouter',
  apiKey?: string | null,
  customBaseUrl?: string | null
): Promise<boolean> {
  const normalized = modelId.trim();
  if (providerId === 'custom') return true;
  if (providerId === 'openrouter' && (normalized === 'openrouter/free' || normalized.endsWith(':free'))) {
    return true;
  }
  try {
    const catalog = await getModelsCatalog(providerId, apiKey, customBaseUrl);
    const match = catalog.find((m) => m.id === normalized);
    if (!match) return false;
    return isModelFreeForProvider(match, providerId);
  } catch {
    return false;
  }
}

function shouldEnforcePaidLockServer(params: {
  provider: ApiProviderId;
  source: 'session' | 'env' | 'none';
  paidUnlocked: boolean;
  modelIsFree: boolean;
}): boolean {
  if (params.paidUnlocked || params.modelIsFree) return false;
  if (params.provider === 'custom') return false;
  if (params.provider === 'openrouter') return true;
  if (params.source === 'env') return true;
  return isPaidPasswordConfigured();
}

async function verifyProviderCredentialsServer(params: {
  provider: ApiProviderId;
  apiKey?: string;
  customBaseUrl?: string;
}): Promise<
  | { ok: true; keyInfo: StoredOpenRouterConfig['keyInfo'] }
  | { ok: false; status: number; error: string }
> {
  const def = getProviderDefinition(params.provider);
  let baseUrl: string;
  try {
    baseUrl = await validateAndResolveOutboundBaseUrl(params.provider, params.customBaseUrl);
  } catch (err) {
    return {
      ok: false,
      status: err instanceof OutboundUrlError ? err.status : 400,
      error: err instanceof Error ? err.message : 'Ungültige Endpunkt-URL.',
    };
  }
  const key = params.apiKey ? sanitizeProviderApiKey(params.apiKey) : '';

  if (!key && !def.optionalKey) {
    return { ok: false, status: 400, error: `Der ${def.name} API-Schlüssel ist leer oder ungültig formatiert.` };
  }

  try {
    if (params.provider === 'openrouter') {
      const verifyRes = await fetch('https://openrouter.ai/api/v1/auth/key', {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!verifyRes.ok) {
        const errText = await verifyRes.text().catch(() => '');
        return {
          ok: false,
          status: 400,
          error:
            verifyRes.status === 401 || verifyRes.status === 403
              ? 'Der OpenRouter API-Schlüssel wurde abgelehnt oder ist ungültig formatiert (bitte nur den Schlüssel z. B. sk-or-v1-… ohne Anführungszeichen oder „Bearer“ einfügen).'
              : `OpenRouter-Prüfung fehlgeschlagen (HTTP ${verifyRes.status}). ${errText}`.trim(),
        };
      }
      const verifyJson = (await verifyRes.json().catch(() => null)) as {
        data?: { label?: string | null; limit?: number | null; usage?: number | null; is_free_tier?: boolean | null };
      } | null;
      return {
        ok: true,
        keyInfo: verifyJson?.data
          ? {
              label: verifyJson.data.label ?? null,
              limit: verifyJson.data.limit ?? null,
              usage: verifyJson.data.usage ?? null,
              isFreeTier: verifyJson.data.is_free_tier ?? null,
            }
          : null,
      };
    }

    if (params.provider === 'huggingface') {
      const verifyRes = await fetch('https://huggingface.co/api/whoami-v2', {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!verifyRes.ok) {
        return {
          ok: false,
          status: 400,
          error: 'Hugging Face Token wurde abgelehnt (401/403). Bitte prüfe deinen hf_… Token mit Inference-Berechtigung.',
        };
      }
      const who = (await verifyRes.json().catch(() => null)) as { name?: string } | null;
      return {
        ok: true,
        keyInfo: who?.name ? { label: who.name } : null,
      };
    }

    if (params.provider === 'requesty') {
      const probeRes = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: def.defaultModel,
          messages: [{ role: 'user', content: 'ok' }],
          max_tokens: 1,
        }),
      });
      if (probeRes.status === 401 || probeRes.status === 403) {
        return {
          ok: false,
          status: 400,
          error: `Requesty API-Schlüssel wurde abgelehnt (HTTP ${probeRes.status}).`,
        };
      }
      return { ok: true, keyInfo: null };
    }

    const headers: Record<string, string> = {};
    if (params.provider === 'anthropic') {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else if (key) {
      headers['Authorization'] = `Bearer ${key}`;
    }

    const verifyRes = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers,
      redirect: params.provider === 'custom' ? 'manual' : 'follow',
      signal: AbortSignal.timeout(8000),
    });

    if (verifyRes.status === 401 || verifyRes.status === 403) {
      return {
        ok: false,
        status: 400,
        error: `${def.name} API-Schlüssel wurde abgelehnt (HTTP ${verifyRes.status}).`,
      };
    }

    if (!verifyRes.ok) {
      const errText = await verifyRes.text().catch(() => '');
      if (params.provider === 'gemini' && /api[_\s]*key|permission/i.test(errText)) {
        return {
          ok: false,
          status: 400,
          error: 'Der Google Gemini API-Schlüssel ist ungültig.',
        };
      }
      if (params.provider === 'custom') {
        if (verifyRes.status === 404) {
          return { ok: true, keyInfo: null };
        }
        return {
          ok: false,
          status: 400,
          error: `Custom-Endpunkt unter ${baseUrl} antwortete mit HTTP ${verifyRes.status}.`,
        };
      }
      return {
        ok: false,
        status: 400,
        error: `${def.name}-Prüfung fehlgeschlagen (HTTP ${verifyRes.status}). ${errText.slice(0, 160)}`.trim(),
      };
    }

    return { ok: true, keyInfo: null };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `Verbindung zu ${def.name} fehlgeschlagen: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
    };
  }
}

async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseServerRetryAfterMs(headers: Headers, bodyText: string, attempt: number): number {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const sec = Number(retryAfter);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(20000, Math.max(1000, Math.round(sec * 1000)));
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs)) {
      const diff = dateMs - Date.now();
      if (diff > 0) return Math.min(20000, Math.max(1000, diff));
    }
  }
  const match = bodyText.match(/try again in\s+(\d+(?:\.\d+)?)\s*(s|sec|seconds|ms)?/i);
  if (match) {
    const val = Number(match[1]);
    if (Number.isFinite(val) && val > 0) {
      const ms = match[2]?.toLowerCase() === 'ms' ? val : val * 1000;
      return Math.min(20000, Math.max(1000, Math.round(ms)));
    }
  }
  return (attempt === 0 ? 2500 : 5500) + Math.floor(Math.random() * 500);
}

async function verifyOpenRouterKeyValid(apiKey: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch('https://openrouter.ai/api/v1/auth/key', {
      method: 'GET',
      signal,
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function validateSearxngUrlServer(rawUrl?: string | null): Promise<string> {
  const normalized = normalizeSearxngBaseUrl(rawUrl || '');
  if (!normalized) return '';
  return validateAndResolveOutboundBaseUrl('custom', normalized);
}

async function executeSearchServer(params: {
  provider: SearchProviderId;
  apiKey: string | null;
  searxngUrl: string;
  query: string;
  maxResults?: number;
  deep?: boolean;
  signal?: AbortSignal;
}): Promise<ChatSearchSource[]> {
  const deep = params.deep === true;
  const query = params.query.trim().slice(0, 600);
  const maxResults = Math.min(8, Math.max(1, params.maxResults || 5));
  if (!query) return [];

  if (params.provider === 'langsearch') {
    return searchLangSearch(params.apiKey || '', query, maxResults, params.signal);
  }

  if (params.provider === 'tavily') {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      signal: params.signal ?? AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: params.apiKey || '',
        query,
        max_results: maxResults,
        search_depth: deep ? 'advanced' : 'basic', include_raw_content: deep,
        include_answer: false,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new OutboundUrlError(`Tavily-Fehler (HTTP ${res.status}): ${txt.slice(0, 180)}`, res.status === 401 ? 401 : 502);
    }
    const json = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; raw_content?: string; content?: string; score?: number }>;
    };
    return (json.results || [])
      .filter((r) => typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
      .slice(0, maxResults)
      .map((r) => ({
        title: (r.title || r.url || '').slice(0, 200),
        url: r.url!,
        pageText: deep && typeof r.raw_content === 'string' ? r.raw_content.slice(0, 30000) : undefined,
        snippet: (r.content || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        score: typeof r.score === 'number' ? r.score : undefined,
      }));
  }

  if (params.provider === 'brave') {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(maxResults));
    const res = await fetch(url.toString(), {
      method: 'GET',
      signal: params.signal ?? AbortSignal.timeout(12000),
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': params.apiKey || '',
      },
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new OutboundUrlError(`Brave Search-Fehler (HTTP ${res.status}): ${txt.slice(0, 180)}`, res.status === 401 || res.status === 403 ? 401 : 502);
    }
    const json = (await res.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    };
    return (json.web?.results || [])
      .filter((r) => typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
      .slice(0, maxResults)
      .map((r) => ({
        title: (r.title || r.url || '').slice(0, 200),
        url: r.url!,
        snippet: (r.description || '').replace(/\s+/g, ' ').trim().slice(0, 500),
      }));
  }

  if (params.provider === 'serper') {
    const res = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      signal: params.signal ?? AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': params.apiKey || '',
      },
      body: JSON.stringify({ q: query, num: maxResults }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new OutboundUrlError(`Serper-Fehler (HTTP ${res.status}): ${txt.slice(0, 180)}`, res.status === 401 || res.status === 403 ? 401 : 502);
    }
    const json = (await res.json()) as {
      organic?: Array<{ title?: string; link?: string; snippet?: string }>;
    };
    return (json.organic || [])
      .filter((r) => typeof r.link === 'string' && /^https?:\/\//i.test(r.link))
      .slice(0, maxResults)
      .map((r) => ({
        title: (r.title || r.link || '').slice(0, 200),
        url: r.link!,
        snippet: (r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 500),
      }));
  }

  if (params.provider === 'exa') {
    const res = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      signal: params.signal ?? AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey || '',
      },
      body: JSON.stringify({
        query,
        numResults: maxResults,
        contents: { text: { maxCharacters: deep ? 30000 : 450 } },
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new OutboundUrlError(`Exa-Fehler (HTTP ${res.status}): ${txt.slice(0, 180)}`, res.status === 401 || res.status === 403 ? 401 : 502);
    }
    const json = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; text?: string; score?: number }>;
    };
    return (json.results || [])
      .filter((r) => typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
      .slice(0, maxResults)
      .map((r) => ({
        title: (r.title || r.url || '').slice(0, 200),
        url: r.url!,
        pageText: deep && typeof r.text === 'string' ? r.text.slice(0, 30000) : undefined,
        snippet: (r.text || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        score: typeof r.score === 'number' ? r.score : undefined,
      }));
  }

  // SearXNG
  const safeBase = await validateSearxngUrlServer(params.searxngUrl);
  if (!safeBase) {
    throw new OutboundUrlError('Bitte gib eine gültige SearXNG-Basis-URL ein.', 400);
  }
  const searxUrl = new URL(`${safeBase}/search`);
  searxUrl.searchParams.set('q', query);
  searxUrl.searchParams.set('format', 'json');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (params.apiKey) headers['Authorization'] = `Bearer ${params.apiKey}`;
  const res = await fetch(searxUrl.toString(), {
    method: 'GET',
    redirect: 'manual',
    signal: params.signal ?? AbortSignal.timeout(12000),
    headers,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new OutboundUrlError(`SearXNG-Fehler (HTTP ${res.status}): ${txt.slice(0, 180)}`, 502);
  }
  const json = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string; score?: number }>;
  };
  return (json.results || [])
    .filter((r) => typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
    .slice(0, maxResults)
    .map((r) => ({
      title: (r.title || r.url || '').slice(0, 200),
      url: r.url!,
      snippet: (r.content || '').replace(/\s+/g, ' ').trim().slice(0, 500),
      score: typeof r.score === 'number' ? r.score : undefined,
    }));
}

async function verifySearchCredentialsServer(params: {
  provider: SearchProviderId;
  apiKey?: string;
  searxngUrl?: string;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const def = getSearchProviderDefinition(params.provider);
  const cleanKey = params.apiKey ? sanitizeSearchApiKey(params.apiKey) : '';
  if (!cleanKey && !def.optionalKey) {
    return { ok: false, status: 400, error: `Der ${def.name} API-Schlüssel ist leer oder ungültig.` };
  }
  try {
    const safeUrl = params.provider === 'searxng' ? await validateSearxngUrlServer(params.searxngUrl) : '';
    if (params.provider === 'searxng' && !safeUrl) {
      return { ok: false, status: 400, error: 'Bitte gib eine gültige SearXNG-URL ein.' };
    }
    await executeSearchServer({
      provider: params.provider,
      apiKey: cleanKey || null,
      searxngUrl: safeUrl,
      query: 'test',
      maxResults: 1,
      signal: AbortSignal.timeout(9000),
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      status: err instanceof OutboundUrlError ? err.status : 400,
      error: err instanceof Error ? err.message : `${def.name}-Prüfung fehlgeschlagen.`,
    };
  }
}

function getChatsFilePath(sid: string): string {
  if (!/^[a-f0-9]{32}$/.test(sid)) {
    throw new Error('Invalid session identifier');
  }
  return path.join(CHATS_DIR, `${sid}.json`);
}

function chatSources(raw: unknown): ChatSearchSource[] | undefined {
  if (!Array.isArray(raw)) return;
  // A full fact check can cite multiple independent sets of search results.
  return raw.filter(s => s && typeof s.url === 'string').map(s => ({
    reused: s.reused === true || undefined,
    title: String(s.title || s.url).slice(0, 200),
    url: s.url.slice(0, 1000),
    snippet: String(s.snippet || '').slice(0, 500),
  }));
}

function sanitizeChatSession(raw: unknown): ChatSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(obj.id) ? obj.id : '';
  if (!id) return null;
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 120) || 'Neuer Chat' : 'Neuer Chat';
  const createdAt = typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString();
  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : createdAt;
  const rawMessages = Array.isArray(obj.messages) ? obj.messages : [];
  const messages = rawMessages
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
    .map((m) => {
      const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user';
      const content = typeof m.content === 'string' ? m.content : '';
      const msgId = typeof m.id === 'string' && m.id.trim() ? m.id.slice(0, 80) : crypto.randomUUID();
      const reasoning = typeof m.reasoning === 'string' && m.reasoning ? m.reasoning.slice(0, 40000) : undefined;
      const model = typeof m.model === 'string' ? m.model.slice(0, 120) : undefined;
      const msgCreatedAt = typeof m.createdAt === 'string' ? m.createdAt : createdAt;
      const searchQuery = typeof m.searchQuery === 'string' ? m.searchQuery.slice(0, 300) : undefined;
      const sources = chatSources(m.sources);
      const attachments = Array.isArray(m.attachments)
        ? m.attachments
            .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
            .slice(0, 5)
            .map((a) => ({
              id: typeof a.id === 'string' && a.id.trim() ? a.id.slice(0, 80) : crypto.randomUUID(),
              name: String(a.name || 'file.txt').slice(0, 120),
              size: Number(a.size) || 0,
              content: String(a.content || '').slice(0, 250000),
            }))
        : undefined;
      const rawVersions = Array.isArray(m.versions)
        ? m.versions.filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
        : [];
      const selectedIndex = typeof m.activeVersionIndex === 'number' && Number.isFinite(m.activeVersionIndex)
        ? Math.max(0, Math.min(rawVersions.length - 1, Math.round(m.activeVersionIndex)))
        : rawVersions.length - 1;
      const selectedVersion = rawVersions[selectedIndex];
      const keptVersions = rawVersions.slice(-10);
      if (selectedVersion && !keptVersions.includes(selectedVersion)) keptVersions[0] = selectedVersion;
      const versions = keptVersions.length
        ? keptVersions.map((v) => ({
              content: typeof v.content === 'string' ? v.content : '',
              draftOffset: typeof v.draftOffset === 'number' ? v.draftOffset : undefined,
              interrupted: v.interrupted === true || undefined,
              searchQuery: typeof v.searchQuery === 'string' ? v.searchQuery.slice(0, 300) : undefined,
              reasoning: typeof v.reasoning === 'string' ? v.reasoning.slice(0, 40000) : undefined,
              model: typeof v.model === 'string' ? v.model.slice(0, 120) : undefined,
              createdAt: typeof v.createdAt === 'string' ? v.createdAt : createdAt,
              sources: chatSources(v.sources),
            }))
        : undefined;
      const activeVersionIndex = selectedVersion ? keptVersions.indexOf(selectedVersion) : undefined;

      return {
        id: msgId,
        role,
        content,
        reasoning,
        model,
        sources,
        searchQuery,
        attachments,
        draftOffset: typeof m.draftOffset === 'number' ? m.draftOffset : undefined,
        interrupted: m.interrupted === true || undefined,
        correctionDraft: typeof m.correctionDraft === 'string' ? m.correctionDraft : undefined,
        taskStart: role === 'user' && typeof m.taskStart === 'boolean' ? m.taskStart : undefined,
        resumeTaskId: role === 'user' && typeof m.resumeTaskId === 'string' && m.resumeTaskId.length <= 80
          ? m.resumeTaskId : undefined,
        documentRole: ['source', 'editor', 'passage', 'discussion', 'saved', 'decision'].includes(String(m.documentRole))
          ? m.documentRole as NonNullable<ChatSession['messages'][number]['documentRole']> : undefined,
        researchMode: m.researchMode === 'deep' ? 'deep' as const : m.researchMode === 'quick' ? 'quick' as const : undefined,
        researchCache: typeof m.researchCache === 'string' && m.researchCache.length <= 400000 ? m.researchCache : undefined,
        draftContext: typeof m.draftContext === 'string' ? m.draftContext.slice(0, 32000) : undefined,
        versions,
        activeVersionIndex,
        createdAt: msgCreatedAt,
      };
    });

  return {
    id,
    title,
    applyPreferences: obj.applyPreferences !== false,
    systemPrompt: typeof obj.systemPrompt === 'string' ? obj.systemPrompt.slice(0, 4000) : undefined,
    temperature:
      typeof obj.temperature === 'number' && Number.isFinite(obj.temperature)
        ? Math.min(2, Math.max(0, obj.temperature))
        : undefined,
    createdAt,
    updatedAt,
    messages,
  };
}

function readChats(sid: string): ChatSession[] {
  const filePath = getChatsFilePath(sid);
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Invalid chat history');
  return parsed
    .map(sanitizeChatSession)
    .filter((s): s is ChatSession => Boolean(s))
    .sort(compareChats);
}

function writeChats(sid: string, sessions: ChatSession[]) {
  const filePath = getChatsFilePath(sid);
  const temporary = filePath + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(sessions), 'utf8');
  fs.renameSync(temporary, filePath);
}

async function fetchProviderChatWithRetry(params: {
  provider: ApiProviderId;
  customBaseUrl?: string;
  apiKey: string | null;
  appUrl: string;
  model: string;
  temperature: number;
  system: string;
  userContent?: string;
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  omitReasoningNone?: boolean;
  stream: boolean;
  enforceZdr: boolean;
  signal?: AbortSignal;
  maxRetries?: number;
}): Promise<{ upstream: Awaited<ReturnType<typeof fetch>>; errPreview?: string; protocol: 'openai' | 'anthropic' }> {
  const def = getProviderDefinition(params.provider);
  const baseUrl = await validateAndResolveOutboundBaseUrl(params.provider, params.customBaseUrl);
  const redirectMode: 'manual' | 'follow' = params.provider === 'custom' ? 'manual' : 'follow';
  const maxRetries = params.maxRetries ?? 2;

  const conversationMessages: Array<{ role: 'user' | 'assistant'; content: string }> =
    params.messages && params.messages.length > 0
      ? params.messages
      : [{ role: 'user', content: params.userContent || '' }];

  if (def.protocol === 'anthropic') {
    const bodyPayload: Record<string, unknown> = {
      model: params.model,
      max_tokens: 8192,
      stream: params.stream,
      temperature: Math.min(1, Math.max(0, params.temperature)),
      messages: conversationMessages,
    };
    if (params.system.trim().length > 0) {
      bodyPayload.system = params.system;
    }

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const upstream = await fetch(`${baseUrl}/messages`, {
        method: 'POST',
        signal: params.signal,
        headers: {
          'x-api-key': params.apiKey || '',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      });

      if ((upstream.status === 429 || upstream.status === 503 || upstream.status === 529) && attempt < maxRetries) {
        const errText = await upstream.text().catch(() => '');
        const waitMs = parseServerRetryAfterMs(upstream.headers, errText, attempt);
        await sleepWithSignal(waitMs, params.signal);
        continue;
      }

      return { upstream, protocol: 'anthropic' };
    }
    throw new Error(`${def.name}-Anfrage nach Wiederholungen fehlgeschlagen.`);
  }

  // OpenAI-compatible protocol
  const isOpenRouter = params.provider === 'openrouter';
  let includeReasoningNone = isOpenRouter && !params.omitReasoningNone;
  let includeTemperature = true;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const openAiMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
    if (params.system.trim().length > 0) {
      openAiMessages.push({ role: 'system', content: params.system });
    }
    for (const msg of conversationMessages) {
      openAiMessages.push({ role: msg.role, content: msg.content });
    }

    const coreBody: Record<string, unknown> = {
      model: params.model,
      stream: params.stream,
      messages: openAiMessages,
    };
    if (includeTemperature) {
      coreBody.temperature = params.temperature;
    }
    if (isOpenRouter) {
      coreBody.provider = params.enforceZdr
        ? { sort: 'latency', zdr: true, data_collection: 'deny' }
        : { sort: 'latency' };
      if (includeReasoningNone) {
        coreBody.reasoning = { effort: 'none' };
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (params.apiKey) {
      headers['Authorization'] = `Bearer ${params.apiKey}`;
    }
    if (isOpenRouter) {
      headers['HTTP-Referer'] = params.appUrl;
      headers['X-Title'] = 'uxz Write & Translate';
    }

    let upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: params.signal,
      redirect: redirectMode,
      headers,
      body: JSON.stringify(coreBody),
    });

    if (upstream.status === 400) {
      const preview = await upstream.text().catch(() => '');
      if (includeReasoningNone && /reasoning|effort/i.test(preview)) {
        includeReasoningNone = false;
        delete coreBody.reasoning;
        upstream = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          signal: params.signal,
          redirect: redirectMode,
          headers,
          body: JSON.stringify(coreBody),
        });
      } else if (includeTemperature && /temperature/i.test(preview)) {
        includeTemperature = false;
        delete coreBody.temperature;
        upstream = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          signal: params.signal,
          redirect: redirectMode,
          headers,
          body: JSON.stringify(coreBody),
        });
      } else {
        return { upstream, errPreview: preview, protocol: 'openai' };
      }
    }

    if (
      isOpenRouter &&
      upstream.status === 401 &&
      attempt < maxRetries &&
      params.model === 'openrouter/free' &&
      params.apiKey
    ) {
      const errPeek = await upstream.clone().text().catch(() => '');
      if (/missing auth|authentication header|no cookie auth/i.test(errPeek)) {
        const keyValid = await verifyOpenRouterKeyValid(params.apiKey, params.signal);
        if (keyValid) {
          await sleepWithSignal(600, params.signal);
          continue;
        }
      }
    }

    if ((upstream.status === 429 || upstream.status === 503) && attempt < maxRetries) {
      const errText = await upstream.text().catch(() => '');
      const waitMs = parseServerRetryAfterMs(upstream.headers, errText, attempt);
      await sleepWithSignal(waitMs, params.signal);
      continue;
    }

    return { upstream, protocol: 'openai' };
  }

  throw new Error(`${def.name}-Anfrage nach Wiederholungen fehlgeschlagen.`);
}

function extractTextFromNonStreamingResponse(protocol: 'openai' | 'anthropic', json: unknown): string {
  if (!json || typeof json !== 'object') return '';
  if (protocol === 'anthropic') {
    const blocks = (json as { content?: Array<{ type?: string; text?: string }> }).content;
    if (!Array.isArray(blocks)) return '';
    return blocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('')
      .trim();
  }
  const choices = (json as { choices?: Array<{ message?: { content?: string } }> }).choices;
  return choices?.[0]?.message?.content?.trim() || '';
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  // Saved conversations include attachments, complete revisions and per-claim sources.
  app.use('/api/chats', express.json({ limit: '12mb' }));
  app.use(express.json({ limit: '1mb' }));

  // Lightweight gzip compression for JSON API payloads (excludes SSE streams)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const accept = (req.headers['accept-encoding'] || '').toLowerCase();
    if (!accept.includes('gzip')) {
      next();
      return;
    }
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent) {
        return origJson(body);
      }
      const jsonStr = JSON.stringify(body);
      if (Buffer.byteLength(jsonStr, 'utf8') < 512) {
        return origJson(body);
      }
      zlib.gzip(Buffer.from(jsonStr, 'utf8'), (err, gz) => {
        if (err || res.headersSent) {
          origJson(body);
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(gz.length));
        res.send(gz);
      });
      return res;
    }) as Response['json'];
    next();
  });

  // Same-origin CSRF guard on state-changing API routes
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    const secFetchSite = (req.header('sec-fetch-site') || '').toLowerCase();
    if (secFetchSite === 'cross-site') {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    const originHeader = req.header('origin');
    if (originHeader !== undefined) {
      if (originHeader === 'null' || !originHeader) {
        res.status(403).json({ error: 'Origin mismatch.' });
        return;
      }
      const forwardedHost = (req.header('x-forwarded-host') || req.header('host') || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      try {
        const originHost = new URL(originHeader).host.toLowerCase();
        if (forwardedHost && originHost !== forwardedHost) {
          res.status(403).json({ error: 'Origin mismatch.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid Origin header.' });
        return;
      }
    }
    next();
  });

  app.get('/api/openrouter/status', async (req: Request, res: Response) => {
    ensureSessionId(req, res);
    const reqProvider = isValidProviderId(req.query.provider) ? req.query.provider : undefined;
    const auth = resolveOpenRouterAuth(req, reqProvider);
    const def = getProviderDefinition(auth.provider);
    const modelIsFree = await isModelFreeById(auth.model, auth.provider, auth.apiKey, auth.customBaseUrl);
    const secondaryIsFree = await isModelFreeById(
      auth.secondaryModel,
      auth.provider,
      auth.apiKey,
      auth.customBaseUrl
    );
    const needsPrimaryLock = shouldEnforcePaidLockServer({
      provider: auth.provider,
      source: auth.source,
      paidUnlocked: auth.paidUnlocked,
      modelIsFree,
    });
    const needsSecondaryLock = shouldEnforcePaidLockServer({
      provider: auth.provider,
      source: auth.source,
      paidUnlocked: auth.paidUnlocked,
      modelIsFree: secondaryIsFree,
    });
    const search = resolveSearchAuth(req);
    const fallbackModel = auth.provider === 'openrouter' ? DEFAULT_MODEL : def.defaultModel;
    res.json({
      configured: auth.configured,
      provider: auth.provider,
      customBaseUrl: auth.customBaseUrl,
      configuredProviders: auth.configuredProviders,
      source: auth.source,
      keyPreview: auth.apiKey ? maskApiKey(auth.apiKey) : null,
      model: needsPrimaryLock ? fallbackModel : auth.model,
      dualReviewEnabled: auth.dualReviewEnabled,
      secondaryModel: needsSecondaryLock ? fallbackModel : auth.secondaryModel,
      enforceZdr: auth.enforceZdr,
      paidModelsUnlocked: auth.paidUnlocked,
      paidModelsPasswordConfigured: isPaidPasswordConfigured(),
      keyInfo: auth.keyInfo ?? null,
      search: search.status,
    });
  });

  app.post('/api/openrouter/unlock-paid', (req: Request, res: Response) => {
    ensureSessionId(req, res);
    const { password } = req.body as { password?: string };

    if (typeof password !== 'string' || password.length === 0) {
      res.status(400).json({ error: 'Bitte gib ein Passwort ein.' });
      return;
    }

    if (!isPaidPasswordConfigured()) {
      if (password.length < 6) {
        res.status(400).json({ error: 'Das Passwort muss mindestens 6 Zeichen lang sein.' });
        return;
      }
      initializePaidPassword(password);
    } else if (!verifyPaidPassword(password)) {
      res.status(401).json({ error: 'Falsches Passwort.' });
      return;
    }

    const cookies = parseCookies(req);
    const existingSealed = cookies['ts_or_cfg'];
    const existing = existingSealed ? unsealPayload(existingSealed) : null;

    const payload: StoredOpenRouterConfig = {
      ...existing,
      paidUnlocked: true,
      updatedAt: new Date().toISOString(),
    };

    const sealed = sealPayload(payload);
    setSecureCookie(req, res, 'ts_or_cfg', sealed, 60 * 60 * 24 * 30);

    const auth = resolveOpenRouterAuth(req);
    const search = resolveSearchAuth(req);
    res.json({
      configured: auth.configured,
      provider: auth.provider,
      customBaseUrl: auth.customBaseUrl,
      configuredProviders: auth.configuredProviders,
      source: auth.source,
      keyPreview: auth.apiKey ? maskApiKey(auth.apiKey) : null,
      model: auth.model,
      dualReviewEnabled: auth.dualReviewEnabled,
      secondaryModel: auth.secondaryModel,
      enforceZdr: auth.enforceZdr,
      paidModelsUnlocked: true,
      paidModelsPasswordConfigured: true,
      keyInfo: auth.keyInfo ?? null,
      search: search.status,
    });
  });

  app.post('/api/openrouter/lock-paid', async (req: Request, res: Response) => {
    ensureSessionId(req, res);
    const cookies = parseCookies(req);
    const existingSealed = cookies['ts_or_cfg'];
    const existing = existingSealed ? unsealPayload(existingSealed) : null;

    const provider: ApiProviderId = isValidProviderId(existing?.provider) ? existing.provider : 'openrouter';
    const def = getProviderDefinition(provider);
    const fallbackModel = provider === 'openrouter' ? DEFAULT_MODEL : def.defaultModel;
    const authPre = resolveOpenRouterAuth(req, provider);

    const keepModel = await isModelFreeById(authPre.model, provider, authPre.apiKey, authPre.customBaseUrl);
    const nextModel = keepModel ? authPre.model : fallbackModel;

    const keepSecondary = await isModelFreeById(
      authPre.secondaryModel,
      provider,
      authPre.apiKey,
      authPre.customBaseUrl
    );
    const nextSecondary = keepSecondary ? authPre.secondaryModel : fallbackModel;

    const modelsByProvider = { ...(existing?.modelsByProvider || {}), [provider]: nextModel };
    const secondaryModelsByProvider = {
      ...(existing?.secondaryModelsByProvider || {}),
      [provider]: nextSecondary,
    };

    const payload: StoredOpenRouterConfig = {
      ...existing,
      provider,
      model: nextModel,
      secondaryModel: nextSecondary,
      modelsByProvider,
      secondaryModelsByProvider,
      paidUnlocked: false,
      updatedAt: new Date().toISOString(),
    };

    const sealed = sealPayload(payload);
    setSecureCookie(req, res, 'ts_or_cfg', sealed, 60 * 60 * 24 * 30);

    const search = resolveSearchAuth(req);
    res.json({
      configured: authPre.configured,
      provider,
      customBaseUrl: authPre.customBaseUrl,
      configuredProviders: authPre.configuredProviders,
      source: authPre.source,
      keyPreview: authPre.apiKey ? maskApiKey(authPre.apiKey) : null,
      model: nextModel,
      dualReviewEnabled: authPre.dualReviewEnabled,
      secondaryModel: nextSecondary,
      enforceZdr: authPre.enforceZdr,
      paidModelsUnlocked: false,
      paidModelsPasswordConfigured: isPaidPasswordConfigured(),
      keyInfo: authPre.keyInfo ?? null,
      search: search.status,
    });
  });

  app.post('/api/openrouter/config', async (req: Request, res: Response) => {
    ensureSessionId(req, res);
    const {
      provider: reqProvider,
      customBaseUrl,
      apiKey,
      model,
      dualReviewEnabled,
      secondaryModel,
      enforceZdr,
      searchProvider: reqSearchProvider,
      searchApiKey,
      searxngUrl,
      removeSearchProvider,
    } = req.body as {
      provider?: string;
      customBaseUrl?: string;
      apiKey?: string;
      model?: string;
      dualReviewEnabled?: boolean;
      secondaryModel?: string;
      enforceZdr?: boolean;
      searchProvider?: string;
      searchApiKey?: string;
      searxngUrl?: string;
      removeSearchProvider?: string;
    };

    const cookies = parseCookies(req);
    const existingSealed = cookies['ts_or_cfg'];
    const existing = existingSealed ? unsealPayload(existingSealed) : null;
    const paidUnlocked = Boolean(existing?.paidUnlocked);

    const activeProvider: ApiProviderId = isValidProviderId(reqProvider)
      ? reqProvider
      : isValidProviderId(existing?.provider)
        ? existing.provider
        : isValidProviderId(req.header('x-provider-id'))
          ? (req.header('x-provider-id') as ApiProviderId)
          : 'openrouter';

    const def = getProviderDefinition(activeProvider);
    const requestedCustomUrl =
      typeof customBaseUrl === 'string' && customBaseUrl.trim().length > 0
        ? customBaseUrl.trim()
        : existing?.customBaseUrl && (activeProvider === 'custom' || activeProvider === 'requesty')
          ? existing.customBaseUrl
          : '';

    let nextCustomBaseUrl: string;
    try {
      nextCustomBaseUrl = await validateAndResolveOutboundBaseUrl(activeProvider, requestedCustomUrl);
    } catch (err) {
      res.status(err instanceof OutboundUrlError ? err.status : 400).json({
        error: err instanceof Error ? err.message : 'Ungültige Endpunkt-URL.',
      });
      return;
    }

    const apiKeysMap: Partial<Record<ApiProviderId, string>> = { ...(existing?.apiKeys || {}) };
    if (existing?.apiKey && !apiKeysMap.openrouter) {
      apiKeysMap.openrouter = existing.apiKey;
    }

    let nextKeyInfo = activeProvider === 'openrouter' ? existing?.keyInfo ?? null : null;

    if (typeof apiKey === 'string' && apiKey.trim().length > 0) {
      const candidateKey = sanitizeProviderApiKey(apiKey);
      const check = await verifyProviderCredentialsServer({
        provider: activeProvider,
        apiKey: candidateKey,
        customBaseUrl: nextCustomBaseUrl,
      });
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      apiKeysMap[activeProvider] = candidateKey;
      if (activeProvider === 'openrouter') {
        nextKeyInfo = check.keyInfo ?? null;
      }
    }

    const activeKeyForProvider =
      apiKeysMap[activeProvider] ||
      sanitizeProviderApiKey(
        req.header('x-provider-key') || (activeProvider === 'openrouter' ? req.header('x-openrouter-key') || '' : '')
      ) ||
      getEnvApiKeyForProvider(activeProvider) ||
      null;

    const keySource: 'session' | 'env' | 'none' = apiKeysMap[activeProvider]
      ? 'session'
      : getEnvApiKeyForProvider(activeProvider)
        ? 'env'
        : activeProvider === 'custom'
          ? 'session'
          : 'none';

    const switchingProvider = Boolean(reqProvider && reqProvider !== (existing?.provider || 'openrouter'));
    const modelsByProvider = { ...(existing?.modelsByProvider || {}) };
    const secondaryModelsByProvider = { ...(existing?.secondaryModelsByProvider || {}) };

    const defaultForProvider = activeProvider === 'openrouter' ? DEFAULT_MODEL : def.defaultModel;
    const prevModelForProvider =
      modelsByProvider[activeProvider] ||
      (!switchingProvider && existing?.model ? existing.model : defaultForProvider);
    const prevSecondaryForProvider =
      secondaryModelsByProvider[activeProvider] ||
      (!switchingProvider && existing?.secondaryModel ? existing.secondaryModel : defaultForProvider);

    const nextModel =
      typeof model === 'string' && model.trim().length > 0 ? model.trim() : prevModelForProvider;
    const nextSecondaryModel =
      typeof secondaryModel === 'string' && secondaryModel.trim().length > 0
        ? secondaryModel.trim()
        : prevSecondaryForProvider;

    if (typeof model === 'string' && model.trim().length > 0) {
      const candidateIsFree = await isModelFreeById(
        nextModel,
        activeProvider,
        activeKeyForProvider,
        nextCustomBaseUrl
      );
      if (
        shouldEnforcePaidLockServer({
          provider: activeProvider,
          source: keySource,
          paidUnlocked,
          modelIsFree: candidateIsFree,
        })
      ) {
        res.status(403).json({
          error: 'Kostenpflichtige Modelle sind gesperrt. Bitte gib zuerst das Passwort ein.',
          code: 'PAID_MODEL_LOCKED',
        });
        return;
      }
    }

    if (typeof secondaryModel === 'string' && secondaryModel.trim().length > 0) {
      const candidateIsFree = await isModelFreeById(
        nextSecondaryModel,
        activeProvider,
        activeKeyForProvider,
        nextCustomBaseUrl
      );
      if (
        shouldEnforcePaidLockServer({
          provider: activeProvider,
          source: keySource,
          paidUnlocked,
          modelIsFree: candidateIsFree,
        })
      ) {
        res.status(403).json({
          error: 'Kostenpflichtige Modelle sind gesperrt. Bitte gib zuerst das Passwort ein.',
          code: 'PAID_MODEL_LOCKED',
        });
        return;
      }
    }

    modelsByProvider[activeProvider] = nextModel;
    secondaryModelsByProvider[activeProvider] = nextSecondaryModel;

    const nextDualReview =
      typeof dualReviewEnabled === 'boolean' ? dualReviewEnabled : Boolean(existing?.dualReviewEnabled);
    const nextEnforceZdr = typeof enforceZdr === 'boolean' ? enforceZdr : Boolean(existing?.enforceZdr);

    // Search API configuration handling
    const nextSearchProvider: SearchProviderId = isValidSearchProviderId(reqSearchProvider)
      ? reqSearchProvider
      : isValidSearchProviderId(existing?.searchProvider)
        ? existing.searchProvider
        : isValidSearchProviderId(req.header('x-search-provider'))
          ? (req.header('x-search-provider') as SearchProviderId)
          : 'tavily';

    const nextSearchKeys: Partial<Record<SearchProviderId, string>> = {
      ...(existing?.searchKeys || {}),
    };
    let nextSearxngUrl = normalizeSearxngBaseUrl(
      existing?.searxngUrl || req.header('x-searxng-url') || ''
    );

    if (isValidSearchProviderId(removeSearchProvider)) {
      delete nextSearchKeys[removeSearchProvider];
      if (removeSearchProvider === 'searxng') {
        nextSearxngUrl = '';
      }
    }

    if (typeof searxngUrl === 'string' && searxngUrl.trim().length > 0) {
      try {
        nextSearxngUrl = await validateSearxngUrlServer(searxngUrl);
      } catch (err) {
        res.status(err instanceof OutboundUrlError ? err.status : 400).json({
          error: err instanceof Error ? err.message : 'Ungültige SearXNG-URL.',
        });
        return;
      }
    }

    const candidateSearchKey =
      typeof searchApiKey === 'string' && searchApiKey.trim().length > 0
        ? sanitizeSearchApiKey(searchApiKey)
        : '';

    if (
      candidateSearchKey ||
      (nextSearchProvider === 'searxng' && typeof searxngUrl === 'string' && searxngUrl.trim().length > 0)
    ) {
      const check = await verifySearchCredentialsServer({
        provider: nextSearchProvider,
        apiKey: candidateSearchKey || nextSearchKeys[nextSearchProvider],
        searxngUrl: nextSearxngUrl,
      });
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      if (candidateSearchKey) {
        nextSearchKeys[nextSearchProvider] = candidateSearchKey;
      }
    }

    const payload: StoredOpenRouterConfig = {
      provider: activeProvider,
      customBaseUrl: nextCustomBaseUrl,
      apiKey: apiKeysMap.openrouter,
      apiKeys: apiKeysMap,
      model: nextModel,
      modelsByProvider,
      dualReviewEnabled: nextDualReview,
      secondaryModel: nextSecondaryModel,
      secondaryModelsByProvider,
      enforceZdr: nextEnforceZdr,
      paidUnlocked,
      searchProvider: nextSearchProvider,
      searchKeys: nextSearchKeys,
      searxngUrl: nextSearxngUrl || undefined,
      keyInfo: nextKeyInfo,
      updatedAt: new Date().toISOString(),
    };

    const sealed = sealPayload(payload);
    setSecureCookie(req, res, 'ts_or_cfg', sealed, 60 * 60 * 24 * 30);

    const configuredProviders = getConfiguredProvidersList(payload);
    if (activeProvider === 'custom' && !configuredProviders.includes('custom')) {
      configuredProviders.push('custom');
    }

    const searchEnvKey = getEnvApiKeyForSearchProvider(nextSearchProvider);
    const activeSearchKey =
      nextSearchProvider === 'searxng'
        ? nextSearchKeys.searxng || ''
        : nextSearchKeys[nextSearchProvider] || searchEnvKey || '';
    const searchConfigured =
      nextSearchProvider === 'searxng' ? Boolean(nextSearxngUrl) : Boolean(activeSearchKey);
    const searchSource: SearchStatusInfo['source'] =
      nextSearchProvider === 'searxng'
        ? nextSearxngUrl
          ? existing?.searxngUrl || (typeof searxngUrl === 'string' && searxngUrl.trim())
            ? 'session'
            : searchEnvKey
              ? 'env'
              : 'session'
          : 'none'
        : nextSearchKeys[nextSearchProvider]
          ? 'session'
          : searchEnvKey
            ? 'env'
            : 'none';

    const searchStatus: SearchStatusInfo = {
      provider: nextSearchProvider,
      configured: searchConfigured,
      configuredProviders: getConfiguredSearchProvidersList(payload),
      source: searchSource,
      keyPreview: activeSearchKey ? maskApiKey(activeSearchKey) : null,
      searxngUrl: nextSearxngUrl,
    };

    res.json({
      configured: activeProvider === 'custom' ? true : Boolean(activeKeyForProvider),
      provider: activeProvider,
      customBaseUrl: nextCustomBaseUrl,
      configuredProviders,
      source: keySource,
      keyPreview: activeKeyForProvider ? maskApiKey(activeKeyForProvider) : null,
      model: nextModel,
      dualReviewEnabled: nextDualReview,
      secondaryModel: nextSecondaryModel,
      enforceZdr: nextEnforceZdr,
      paidModelsUnlocked: paidUnlocked,
      paidModelsPasswordConfigured: isPaidPasswordConfigured(),
      keyInfo: activeProvider === 'openrouter' && apiKeysMap.openrouter ? nextKeyInfo : null,
      search: searchStatus,
    });
  });

  app.delete('/api/openrouter/config', (req: Request, res: Response) => {
    ensureSessionId(req, res);
    if (req.query.all === 'true') {
      clearSecureCookie(req, res, 'ts_or_cfg');
      const envKey = getEnvApiKeyForProvider('openrouter');
      const envSearchKey = getEnvApiKeyForSearchProvider('tavily');
      res.json({
        configured: Boolean(envKey),
        provider: 'openrouter',
        customBaseUrl: resolveProviderBaseUrl('openrouter'),
        configuredProviders: envKey ? ['openrouter'] : [],
        source: envKey ? 'env' : 'none',
        keyPreview: envKey ? maskApiKey(envKey) : null,
        model: DEFAULT_MODEL,
        dualReviewEnabled: false,
        secondaryModel: DEFAULT_MODEL,
        enforceZdr: false,
        paidModelsUnlocked: false,
        paidModelsPasswordConfigured: isPaidPasswordConfigured(),
        keyInfo: null,
        search: {
          provider: 'tavily',
          configured: Boolean(envSearchKey),
          configuredProviders: getConfiguredSearchProvidersList(null),
          source: envSearchKey ? 'env' : 'none',
          keyPreview: envSearchKey ? maskApiKey(envSearchKey) : null,
          searxngUrl: getEnvApiKeyForSearchProvider('searxng'),
        },
      });
      return;
    }

    const cookies = parseCookies(req);
    const existingSealed = cookies['ts_or_cfg'];
    const existing = existingSealed ? unsealPayload(existingSealed) : null;
    const paidUnlocked = Boolean(existing?.paidUnlocked);

    const targetProvider: ApiProviderId = isValidProviderId(req.query.provider)
      ? req.query.provider
      : isValidProviderId(existing?.provider)
        ? existing.provider
        : 'openrouter';

    const apiKeysMap: Partial<Record<ApiProviderId, string>> = { ...(existing?.apiKeys || {}) };
    delete apiKeysMap[targetProvider];

    const payload: StoredOpenRouterConfig = {
      ...existing,
      provider: targetProvider,
      apiKey: targetProvider === 'openrouter' ? undefined : existing?.apiKey,
      apiKeys: apiKeysMap,
      keyInfo: targetProvider === 'openrouter' ? null : existing?.keyInfo ?? null,
      paidUnlocked,
      updatedAt: new Date().toISOString(),
    };

    if (
      Object.keys(apiKeysMap).length > 0 ||
      payload.model ||
      paidUnlocked ||
      payload.dualReviewEnabled ||
      payload.secondaryModel ||
      payload.enforceZdr ||
      (payload.searchKeys && Object.keys(payload.searchKeys).length > 0) ||
      payload.searxngUrl
    ) {
      const sealed = sealPayload(payload);
      setSecureCookie(req, res, 'ts_or_cfg', sealed, 60 * 60 * 24 * 30);
    } else {
      clearSecureCookie(req, res, 'ts_or_cfg');
    }

    const envKey = getEnvApiKeyForProvider(targetProvider);
    const def = getProviderDefinition(targetProvider);
    const fallbackModel = targetProvider === 'openrouter' ? DEFAULT_MODEL : def.defaultModel;
    const search = resolveSearchAuth(req);

    res.json({
      configured: targetProvider === 'custom' ? true : Boolean(envKey),
      provider: targetProvider,
      customBaseUrl: resolveProviderBaseUrl(targetProvider, payload.customBaseUrl),
      configuredProviders: getConfiguredProvidersList(payload),
      source: envKey ? 'env' : 'none',
      keyPreview: envKey ? maskApiKey(envKey) : null,
      model: payload.modelsByProvider?.[targetProvider] || payload.model || fallbackModel,
      dualReviewEnabled: Boolean(payload.dualReviewEnabled),
      secondaryModel: payload.secondaryModelsByProvider?.[targetProvider] || payload.secondaryModel || fallbackModel,
      enforceZdr: Boolean(payload.enforceZdr),
      paidModelsUnlocked: paidUnlocked,
      paidModelsPasswordConfigured: isPaidPasswordConfigured(),
      keyInfo: null,
      search: search.status,
    });
  });

  app.get('/api/openrouter/models', async (req: Request, res: Response) => {
    try {
      const reqProvider = isValidProviderId(req.query.provider) ? req.query.provider : undefined;
      const auth = resolveOpenRouterAuth(req, reqProvider);
      const rawCustomBase = typeof req.query.baseUrl === 'string' ? req.query.baseUrl : auth.customBaseUrl;
      const validatedBase = await validateAndResolveOutboundBaseUrl(auth.provider, rawCustomBase);
      const models = await getModelsCatalog(auth.provider, auth.apiKey, validatedBase);
      res.json({ models, provider: auth.provider });
    } catch (err) {
      if (err instanceof OutboundUrlError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(502).json({
        error: `Fehler beim Abrufen der Modelle: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
      });
    }
  });

  app.post('/api/rewrite', async (req: Request, res: Response) => {
    const bodyProvider = isValidProviderId((req.body as { provider?: unknown })?.provider)
      ? ((req.body as { provider: ApiProviderId }).provider)
      : undefined;
    const auth = resolveOpenRouterAuth(req, bodyProvider);
    const def = getProviderDefinition(auth.provider);

    if (!auth.apiKey && !def.optionalKey) {
      res.status(401).json({ error: `Kein ${def.name} API-Schlüssel hinterlegt.` });
      return;
    }

    const {
      text,
      task = 'rewrite',
      sourceLang = 'auto',
      targetLang = 'en-US',
      tone = 'neutral',
      mode = 'style',
      style = 'ausgewogen',
      model: requestedModel,
      verify = false,
      originalText,
      previousContext,
      preferences: bodyPreferences,
    } = req.body as {
      text?: string;
      task?: 'rewrite' | 'translate';
      sourceLang?: string;
      targetLang?: string;
      tone?: 'neutral' | 'formal' | 'informal';
      mode?: 'correction' | 'style';
      style?: string;
      model?: string;
      verify?: boolean;
      originalText?: string;
      previousContext?: string;
      preferences?: PromptPreferencesInput;
    };

    const targetModel =
      typeof requestedModel === 'string' && requestedModel.trim().length > 0
        ? requestedModel.trim()
        : auth.model;

    const modelIsFree = await isModelFreeById(targetModel, auth.provider, auth.apiKey, auth.customBaseUrl);
    if (
      shouldEnforcePaidLockServer({
        provider: auth.provider,
        source: auth.source,
        paidUnlocked: auth.paidUnlocked,
        modelIsFree,
      })
    ) {
      res.status(403).json({
        error: 'Kostenpflichtige Modelle sind gesperrt. Bitte Passwort eingeben.',
        code: 'PAID_MODEL_LOCKED',
      });
      return;
    }

    if (typeof text !== 'string' || text.trim().length === 0) {
      res.status(400).json({ error: 'Bitte gib einen Text zur Bearbeitung ein.' });
      return;
    }

    if (text.length > 40000) {
      res.status(400).json({ error: 'Der Text überschreitet das Limit von 40.000 Zeichen.' });
      return;
    }

    const sid = ensureSessionId(req, res);
    const activePreferences = bodyPreferences ? sanitizePreferences(bodyPreferences) : readPreferences(sid);

    const normalizedMode = mode === 'correction' ? 'correction' : 'style';
    const promptConfig =
      task === 'translate'
        ? verify
          ? buildTranslationVerificationPrompts(targetLang, tone, activePreferences)
          : buildTranslationPrompts(sourceLang, targetLang, tone, previousContext, activePreferences)
        : verify
          ? buildVerificationPrompts(sourceLang, normalizedMode, style, activePreferences)
          : buildRewritePrompts(sourceLang, normalizedMode, style, previousContext, activePreferences);

    const userContent = verify
      ? `Originaltext:\n"""\n${(originalText || text).slice(0, 40000)}\n"""\n\n${
          task === 'translate' ? 'Zu prüfender Übersetzungsentwurf' : 'Zu prüfender Entwurf'
        }:\n"""\n${text}\n"""`
      : text;

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const appUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
      const { upstream, errPreview, protocol } = await fetchProviderChatWithRetry({
        provider: auth.provider,
        customBaseUrl: auth.customBaseUrl,
        apiKey: auth.apiKey,
        appUrl,
        model: targetModel,
        temperature: promptConfig.temperature,
        system: promptConfig.system,
        userContent,
        stream: true,
        enforceZdr: auth.enforceZdr,
        signal: abortController.signal,
        maxRetries: 2,
      });

      if (errPreview !== undefined) {
        let message = `${def.name}-Fehler (HTTP 400)`;
        try {
          const parsed = JSON.parse(errPreview) as { error?: { message?: string } };
          if (parsed?.error?.message) message = parsed.error.message;
        } catch {
          if (errPreview) message = `${message}: ${errPreview.slice(0, 240)}`;
        }
        res.status(400).json({ error: message });
        return;
      }

      if (!upstream.ok || !upstream.body) {
        const errBody = await upstream.text().catch(() => '');
        let message = `${def.name}-Fehler (HTTP ${upstream.status})`;
        try {
          const parsed = JSON.parse(errBody) as { error?: { message?: string } };
          if (parsed?.error?.message) {
            message = parsed.error.message;
          }
        } catch {
          if (errBody) message = `${message}: ${errBody.slice(0, 240)}`;
        }
        if (upstream.status === 401 || /missing auth|authentication header|no cookie auth/i.test(message)) {
          message = `${def.name} Authentifizierung fehlgeschlagen (${message}). Bitte prüfe deinen ${def.name} API-Schlüssel im API-Menü.`;
        }
        res.status(upstream.status >= 400 ? upstream.status : 502).json({ error: message });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const reader = upstream.body.getReader();
      const completion = streamCompletion();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          completion.observe(payload);
          if (payload === '[DONE]') continue;

          try {
            if (protocol === 'anthropic') {
              const parsed = JSON.parse(payload) as {
                type?: string;
                delta?: { type?: string; text?: string };
                error?: { message?: string };
              };
              if (parsed.type === 'error' || parsed.error?.message) {
                res.write(`data: ${JSON.stringify({ error: parsed.error?.message || 'Anthropic Stream-Fehler' })}\n\n`);
                break;
              }
              if (
                parsed.type === 'content_block_delta' &&
                parsed.delta?.type === 'text_delta' &&
                typeof parsed.delta.text === 'string' &&
                parsed.delta.text.length > 0
              ) {
                res.write(`data: ${JSON.stringify({ delta: parsed.delta.text })}\n\n`);
              }
            } else {
              const parsed = JSON.parse(payload) as {
                choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
                error?: { message?: string };
              };
              if (parsed.error?.message) {
                res.write(`data: ${JSON.stringify({ error: parsed.error.message })}\n\n`);
                break;
              }
              const delta = parsed.choices?.[0]?.delta?.content;
              if (typeof delta === 'string' && delta.length > 0) {
                res.write(`data: ${JSON.stringify({ delta })}\n\n`);
              }
            }
          } catch {
            // Ignore malformed SSE comment/keepalive frames
          }
        }
      }

      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(completion.complete() ? { done: true, model: targetModel } : { error: 'Unvollständige Antwort.' })}\n\n`);
        res.end();
      }
    } catch (err) {
      if (err instanceof OutboundUrlError && !res.headersSent) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      if (abortController.signal.aborted) {
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      const message = err instanceof Error ? err.message : `Verbindungsfehler zu ${def.name}.`;
      if (!res.headersSent) {
        res.status(502).json({ error: message });
      } else if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
        res.end();
      }
    }
  });

  app.post('/api/alternatives', async (req: Request, res: Response) => {
    const bodyProvider = isValidProviderId((req.body as { provider?: unknown })?.provider)
      ? ((req.body as { provider: ApiProviderId }).provider)
      : undefined;
    const auth = resolveOpenRouterAuth(req, bodyProvider);
    const def = getProviderDefinition(auth.provider);

    if (!auth.apiKey && !def.optionalKey) {
      res.status(401).json({ error: `Kein ${def.name} API-Schlüssel hinterlegt.` });
      return;
    }

    const {
      fullText,
      sentence,
      task = 'rewrite',
      sourceLang = 'auto',
      targetLang = 'en-US',
      tone = 'neutral',
      mode = 'style',
      style = 'ausgewogen',
      model: requestedModel,
      preferences: bodyPreferences,
    } = req.body as {
      fullText?: string;
      sentence?: string;
      task?: 'rewrite' | 'translate';
      sourceLang?: string;
      targetLang?: string;
      tone?: 'neutral' | 'formal' | 'informal';
      mode?: 'correction' | 'style';
      style?: string;
      model?: string;
      preferences?: PromptPreferencesInput;
    };

    const targetModel =
      typeof requestedModel === 'string' && requestedModel.trim().length > 0
        ? requestedModel.trim()
        : auth.model;

    const modelIsFree = await isModelFreeById(targetModel, auth.provider, auth.apiKey, auth.customBaseUrl);
    if (
      shouldEnforcePaidLockServer({
        provider: auth.provider,
        source: auth.source,
        paidUnlocked: auth.paidUnlocked,
        modelIsFree,
      })
    ) {
      res.status(403).json({
        error: 'Kostenpflichtige Modelle sind gesperrt. Bitte Passwort eingeben.',
        code: 'PAID_MODEL_LOCKED',
      });
      return;
    }

    if (!sentence || !fullText) {
      res.status(400).json({ error: 'Satz und Kontext sind erforderlich.' });
      return;
    }

    const sid = ensureSessionId(req, res);
    const activePreferences = bodyPreferences ? sanitizePreferences(bodyPreferences) : readPreferences(sid);
    const customBlock = buildGlossaryAndRulesPromptBlock(activePreferences);

    const langRule =
      task === 'translate'
        ? `Zielsprache: ${TARGET_LANGUAGE_NAMES[targetLang] || targetLang}`
        : LANGUAGE_INSTRUCTIONS[sourceLang] || LANGUAGE_INSTRUCTIONS.auto;
    const styleHint =
      task === 'translate'
        ? TRANSLATION_TONE_INSTRUCTIONS[tone] || TRANSLATION_TONE_INSTRUCTIONS.neutral
        : mode === 'correction'
          ? 'Variiere nur minimal und bleibe eng am ursprünglichen Tonfall.'
          : STYLE_INSTRUCTIONS[style] || STYLE_INSTRUCTIONS.ausgewogen;

    const systemPrompt = [
      task === 'translate'
        ? 'Du lieferst genau 3 alternative Übersetzungsvarianten für einen markierten Satz im Zieltext.'
        : 'Du lieferst genau 3 alternative Formulierungen für einen markierten Satz im Textkontext.',
      langRule,
      `Stilvorgabe: ${styleHint}`,
      ...(customBlock ? [customBlock] : []),
      'Antworte ausschließlich als gültiges JSON-Objekt im Format: {"alternatives": ["...", "...", "..."]}. Keine Markdown-Codeblöcke, kein Begleittext.',
    ].join('\n');

    try {
      const appUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
      const { upstream, errPreview, protocol } = await fetchProviderChatWithRetry({
        provider: auth.provider,
        customBaseUrl: auth.customBaseUrl,
        apiKey: auth.apiKey,
        appUrl,
        model: targetModel,
        temperature: 0.7,
        system: systemPrompt,
        userContent: `Gesamtkontext:\n${fullText}\n\nZu variierender Satz:\n${sentence}`,
        stream: false,
        enforceZdr: auth.enforceZdr,
        maxRetries: 1,
      });

      if (errPreview !== undefined) {
        res.status(400).json({ error: `Alternativen fehlgeschlagen: ${errPreview.slice(0, 200)}` });
        return;
      }

      if (!upstream.ok) {
        const errBody = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: `Alternativen fehlgeschlagen: ${errBody.slice(0, 200)}` });
        return;
      }

      const json = await upstream.json();
      const raw = extractTextFromNonStreamingResponse(protocol, json);
      const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();

      let alternatives: string[] = [];
      try {
        const parsed = JSON.parse(cleaned) as { alternatives?: unknown };
        if (Array.isArray(parsed.alternatives)) {
          alternatives = parsed.alternatives
            .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
            .slice(0, 3);
        }
      } catch {
        alternatives = cleaned
          .split('\n')
          .map((l) => l.replace(/^\d+[.)]\s*/, '').replace(/^["']|["']$/g, '').trim())
          .filter(Boolean)
          .slice(0, 3);
      }

      res.json({ alternatives });
    } catch (err) {
      if (err instanceof OutboundUrlError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(502).json({
        error: `Fehler beim Abrufen von Alternativen: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
      });
    }
  });

  app.post('/api/analyze-changes', async (req: Request, res: Response) => {
    const bodyProvider = isValidProviderId((req.body as { provider?: unknown })?.provider)
      ? ((req.body as { provider: ApiProviderId }).provider)
      : undefined;
    const auth = resolveOpenRouterAuth(req, bodyProvider);
    const def = getProviderDefinition(auth.provider);

    if (!auth.apiKey && !def.optionalKey) {
      res.status(401).json({ error: `Kein ${def.name} API-Schlüssel hinterlegt.` });
      return;
    }

    const { sourceText, refinedText, hunks, model: requestedModel } = req.body as {
      sourceText?: string;
      refinedText?: string;
      hunks?: Array<{ id: string; before: string; after: string }>;
      model?: string;
    };

    const targetModel =
      typeof requestedModel === 'string' && requestedModel.trim().length > 0
        ? requestedModel.trim()
        : auth.model;

    const modelIsFree = await isModelFreeById(targetModel, auth.provider, auth.apiKey, auth.customBaseUrl);
    if (
      shouldEnforcePaidLockServer({
        provider: auth.provider,
        source: auth.source,
        paidUnlocked: auth.paidUnlocked,
        modelIsFree,
      })
    ) {
      res.status(403).json({
        error: 'Kostenpflichtige Modelle sind gesperrt. Bitte Passwort eingeben.',
        code: 'PAID_MODEL_LOCKED',
      });
      return;
    }

    if (!Array.isArray(hunks) || hunks.length === 0) {
      res.json({ classifications: [] });
      return;
    }

    const compactHunks = hunks.slice(0, 60).map((h) => ({
      id: h.id,
      before: h.before.trim(),
      after: h.after.trim(),
    }));

    const systemPrompt = [
      'Klassifiziere linguistische Textänderungen präzise in genau eine der folgenden Kategorien:',
      '- "rechtschreibung": Tippfehler, Buchstabendreher, Getrennt-/Zusammenschreibung, Groß-/Kleinschreibung, orthografische Fehler.',
      '- "grammatik": Kasus, Tempus, Genus, Numerus, Verbkonjugation, Kongruenz, Satzstellung/Syntaxfehler, fehlende/falsche Artikel oder Präpositionen.',
      '- "zeichensetzung": Kommas, Punkte, Anführungszeichen, Bindestriche, Satzzeichen.',
      '- "stil": Stilistische Umformulierung, Wortwahl, Tonalität, Registerwechsel, eleganterer oder umgangssprachlicher Ausdruck.',
      '- "klarheit": Verdichtung, Streichung von Füllwörtern/Redundanz, verbesserte Verständlichkeit.',
      'Gib zu jedem Eintrag außerdem eine knappe deutsche Begründung (max. 5 Wörter).',
      'Antworte ausschließlich als gültiges JSON-Objekt ohne Markdown-Codeblock:',
      '{"classifications":[{"id":"...","category":"rechtschreibung|grammatik|zeichensetzung|stil|klarheit","reason":"..."}]}',
    ].join('\n');

    try {
      const appUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
      const { upstream, errPreview, protocol } = await fetchProviderChatWithRetry({
        provider: auth.provider,
        customBaseUrl: auth.customBaseUrl,
        apiKey: auth.apiKey,
        appUrl,
        model: targetModel,
        temperature: 0,
        system: systemPrompt,
        userContent: JSON.stringify({
          sourcePreview: (sourceText || '').slice(0, 1500),
          refinedPreview: (refinedText || '').slice(0, 1500),
          changes: compactHunks,
        }),
        stream: false,
        enforceZdr: auth.enforceZdr,
        maxRetries: 1,
      });

      if (errPreview !== undefined) {
        res.status(400).json({ error: `Analyse fehlgeschlagen: ${errPreview.slice(0, 200)}` });
        return;
      }

      if (!upstream.ok) {
        const errBody = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: `Analyse fehlgeschlagen: ${errBody.slice(0, 200)}` });
        return;
      }

      const json = await upstream.json();
      const raw = extractTextFromNonStreamingResponse(protocol, json);
      const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();

      const allowedCategories = new Set([
        'rechtschreibung',
        'grammatik',
        'zeichensetzung',
        'stil',
        'klarheit',
      ]);

      let classifications: Array<{ id: string; category: string; reason: string }> = [];
      try {
        const parsed = JSON.parse(cleaned) as {
          classifications?: Array<{ id?: unknown; category?: unknown; reason?: unknown }>;
        };
        if (Array.isArray(parsed.classifications)) {
          classifications = parsed.classifications
            .filter(
              (item): item is { id: string; category: string; reason?: string } =>
                typeof item.id === 'string' &&
                typeof item.category === 'string' &&
                allowedCategories.has(item.category.toLowerCase())
            )
            .map((item) => ({
              id: item.id,
              category: item.category.toLowerCase(),
              reason: typeof item.reason === 'string' ? item.reason.slice(0, 80) : '',
            }));
        }
      } catch {
        classifications = [];
      }

      res.json({ classifications });
    } catch (err) {
      if (err instanceof OutboundUrlError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(502).json({
        error: `Fehler bei der Änderungsanalyse: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
      });
    }
  });

  app.get('/api/history', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    res.json({ entries: readHistory(sid) });
  });

  app.post('/api/history', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    const { sourceText, refinedText, sourceLang, targetLang, task, mode, style, model, changes } =
      req.body as Partial<HistoryEntry>;

    if (typeof sourceText !== 'string' || typeof refinedText !== 'string' || !sourceText || !refinedText) {
      res.status(400).json({ error: 'Quell- und Zieltext sind erforderlich.' });
      return;
    }

    const existing = readHistory(sid);
    // Avoid saving exact consecutive duplicate
    if (
      existing.length > 0 &&
      existing[0].sourceText === sourceText &&
      existing[0].refinedText === refinedText &&
      existing[0].sourceLang === sourceLang &&
      existing[0].model === model &&
      existing[0].style === style &&
      existing[0].mode === mode &&
      existing[0].task === task &&
      existing[0].targetLang === targetLang
    ) {
      res.json({ entry: existing[0], entries: existing });
      return;
    }

    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      sourceText,
      refinedText,
      sourceLang: sourceLang || 'auto',
      targetLang: typeof targetLang === 'string' && VALID_TARGET_LANGS.has(targetLang) ? targetLang : undefined,
      task: task === 'translate' ? 'translate' : 'rewrite',
      mode: mode === 'correction' ? 'correction' : 'style',
      style: style || 'ausgewogen',
      model: model || DEFAULT_MODEL,
      changes: Array.isArray(changes) ? changes : undefined,
      createdAt: new Date().toISOString(),
    };

    const next = [entry, ...existing].slice(0, 50);
    writeHistory(sid, next);
    res.status(201).json({ entry, entries: next });
  });

  app.delete('/api/history/:id', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    const { id } = req.params;
    const existing = readHistory(sid);
    const next = existing.filter((item) => item.id !== id);
    writeHistory(sid, next);
    res.json({ entries: next });
  });

  app.delete('/api/history', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    writeHistory(sid, []);
    res.json({ entries: [] });
  });

  app.get('/api/preferences', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    res.json(readPreferences(sid));
  });

  app.put('/api/preferences', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    const saved = writePreferences(sid, req.body);
    res.json(saved);
  });

  app.post('/api/search', async (req: Request, res: Response) => {
    ensureSessionId(req, res);
    const { query, maxResults, provider: reqProvider } = req.body as {
      query?: string;
      maxResults?: number;
      provider?: string;
    };

    if (typeof query !== 'string' || query.trim().length === 0) {
      res.status(400).json({ error: 'Bitte gib eine Suchanfrage ein.' });
      return;
    }

    const override = isValidSearchProviderId(reqProvider) ? reqProvider : undefined;
    const auth = resolveSearchAuth(req, override);
    const def = getSearchProviderDefinition(auth.provider);

    if (!auth.status.configured) {
      res.status(401).json({
        error: `Keine ${def.name}-Konfiguration hinterlegt. Bitte unter API & Modelle → Websuche einrichten.`,
        code: 'SEARCH_NOT_CONFIGURED',
      });
      return;
    }

    try {
      const sources = await executeSearchServer({
        provider: auth.provider,
        apiKey: auth.apiKey,
        searxngUrl: auth.searxngUrl,
        query: query.trim(),
        maxResults: typeof maxResults === 'number' ? maxResults : 5,
        deep: req.body.deep === true,
      });
      res.json({ provider: auth.provider, query: query.trim(), sources });
    } catch (err) {
      res.status(err instanceof OutboundUrlError ? err.status : 502).json({
        error: err instanceof Error ? err.message : `Websuche über ${def.name} fehlgeschlagen.`,
      });
    }
  });

  app.post('/api/search-queries', async (req: Request, res: Response) => {
    const bodyProvider = isValidProviderId((req.body as { provider?: unknown })?.provider)
      ? ((req.body as { provider: ApiProviderId }).provider)
      : undefined;
    const auth = resolveOpenRouterAuth(req, bodyProvider);
    const def = getProviderDefinition(auth.provider);
    if (!auth.apiKey && !def.optionalKey) {
      res.status(401).json({ error: `Kein ${def.name} API-Schlüssel hinterlegt.` });
      return;
    }

    const { text, model: requestedModel } = req.body as { text?: string; model?: string };
    const cleanText = typeof text === 'string' ? text.trim().slice(0, 24000) : '';
    if (!cleanText) {
      res.status(400).json({ error: 'Text fehlt.' });
      return;
    }

    const targetModel =
      typeof requestedModel === 'string' && requestedModel.trim().length > 0
        ? requestedModel.trim()
        : auth.model;

    const systemPrompt = SEARCH_PLAN_PROMPT;

    try {
      const appUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
      const { upstream, protocol } = await fetchProviderChatWithRetry({
        provider: auth.provider,
        customBaseUrl: auth.customBaseUrl,
        apiKey: auth.apiKey,
        appUrl,
        model: targetModel,
        temperature: 0,
        system: systemPrompt,
        messages: [{ role: 'user', content: cleanText }],
        stream: false,
        enforceZdr: auth.enforceZdr,
        maxRetries: 1,
      });
      if (!upstream.ok) {
        res.status(502).json({ queries: [] });
        return;
      }
      const json = await upstream.json();
      const raw = extractTextFromNonStreamingResponse(protocol, json);
      const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned) as { queries?: unknown };
      const queries = parseSearchPlan(parsed.queries);
      if (queries === null) res.status(502);
      res.json({ queries });
    } catch {
      res.status(502).json({ queries: null });
    }
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    const bodyProvider = isValidProviderId((req.body as { provider?: unknown })?.provider)
      ? ((req.body as { provider: ApiProviderId }).provider)
      : undefined;
    const auth = resolveOpenRouterAuth(req, bodyProvider);
    const def = getProviderDefinition(auth.provider);

    if (!auth.apiKey && !def.optionalKey) {
      res.status(401).json({ error: `Kein ${def.name} API-Schlüssel hinterlegt.` });
      return;
    }

    const {
      messages: rawMessages,
      systemPrompt,
      applyPreferences = true,
      temperature = 0.6,
      model: requestedModel,
      preferences: bodyPreferences,
      webSearch,
    } = req.body as {
      messages?: Array<{ role?: string; content?: string }>;
      systemPrompt?: string;
      applyPreferences?: boolean;
      temperature?: number;
      model?: string;
      preferences?: PromptPreferencesInput;
      webSearch?: { active?: boolean; provider?: string };
    };

    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      res.status(400).json({ error: 'Mindestens eine Chat-Nachricht ist erforderlich.' });
      return;
    }

    const messages = rawMessages
      .filter((m) => typeof m?.content === 'string' && m.content.trim().length > 0)
      .slice(-60)
      .map((m) => ({
        role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: m.content!.slice(0, 60000),
      }));

    if (messages.length === 0) {
      res.status(400).json({ error: 'Bitte gib eine Nachricht ein.' });
      return;
    }

    const targetModel =
      typeof requestedModel === 'string' && requestedModel.trim().length > 0
        ? requestedModel.trim()
        : auth.model;

    const modelIsFree = await isModelFreeById(targetModel, auth.provider, auth.apiKey, auth.customBaseUrl);
    if (
      shouldEnforcePaidLockServer({
        provider: auth.provider,
        source: auth.source,
        paidUnlocked: auth.paidUnlocked,
        modelIsFree,
      })
    ) {
      res.status(403).json({
        error: 'Kostenpflichtige Modelle sind gesperrt. Bitte Passwort eingeben.',
        code: 'PAID_MODEL_LOCKED',
      });
      return;
    }

    const sid = ensureSessionId(req, res);
    const systemParts: string[] = [];
    if (typeof systemPrompt === 'string' && systemPrompt.trim().length > 0) {
      systemParts.push(systemPrompt.trim().slice(0, 8000));
    } else {
      systemParts.push(DEFAULT_CHAT_PROMPT);
    }
    if (req.body.sectionBatch !== true) systemParts.push(CORRECTION_OUTPUT_INSTRUCTION);
    if (applyPreferences) {
      const activePreferences = bodyPreferences ? sanitizePreferences(bodyPreferences) : readPreferences(sid);
      const customBlock = buildGlossaryAndRulesPromptBlock(activePreferences);
      if (customBlock) {
        systemParts.push(customBlock);
      }
    }
    if (webSearch?.active) {
      const today = new Date().toISOString().slice(0, 10);
      const providerLabel =
        typeof webSearch.provider === 'string' && webSearch.provider.trim()
          ? webSearch.provider.trim().slice(0, 60)
          : 'Web Search';
      systemParts.push(
        `Live-Websuche (${providerLabel}) ist für diese Unterhaltung AKTIV (heutiges Datum: ${today}). Echtzeit-Suchergebnisse aus dem Internet werden automatisch direkt mit der Nutzeranfrage mitgeliefert. Nutze diese Live-Ergebnisse konsequent für die Einzelprüfung, zitiere Quellen immer einzeln als [1], [2] usw. (keine Bereiche wie [1]–[5]) und behaupte NIEMALS, du hättest keinen Zugriff auf das Internet oder aktuelle Informationen.`
      );
    }

    const clampedTemp =
      typeof temperature === 'number' && Number.isFinite(temperature)
        ? Math.min(1.5, Math.max(0, temperature))
        : 0.6;

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const appUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
      const { upstream, errPreview, protocol } = await fetchProviderChatWithRetry({
        provider: auth.provider,
        customBaseUrl: auth.customBaseUrl,
        apiKey: auth.apiKey,
        appUrl,
        model: targetModel,
        temperature: clampedTemp,
        system: systemParts.join('\n\n'),
        messages,
        omitReasoningNone: true,
        stream: true,
        enforceZdr: auth.enforceZdr,
        signal: abortController.signal,
        maxRetries: 2,
      });

      if (errPreview !== undefined) {
        let message = `${def.name}-Fehler (HTTP 400)`;
        try {
          const parsed = JSON.parse(errPreview) as { error?: { message?: string } };
          if (parsed?.error?.message) message = parsed.error.message;
        } catch {
          if (errPreview) message = `${message}: ${errPreview.slice(0, 240)}`;
        }
        res.status(400).json({ error: message });
        return;
      }

      if (!upstream.ok || !upstream.body) {
        const errBody = await upstream.text().catch(() => '');
        let message = `${def.name}-Fehler (HTTP ${upstream.status})`;
        try {
          const parsed = JSON.parse(errBody) as { error?: { message?: string } };
          if (parsed?.error?.message) message = parsed.error.message;
        } catch {
          if (errBody) message = `${message}: ${errBody.slice(0, 240)}`;
        }
        if (upstream.status === 401 || /missing auth|authentication header|no cookie auth/i.test(message)) {
          message = `${def.name} Authentifizierung fehlgeschlagen (${message}). Bitte prüfe deinen ${def.name} API-Schlüssel im API-Menü.`;
        }
        res.status(upstream.status >= 400 ? upstream.status : 502).json({ error: message });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const reader = upstream.body.getReader();
      const completion = streamCompletion();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let insideThinkTag = false;
      let tagCarry = '';

      const emitContentWithThinkSplit = (chunk: string) => {
        if (!chunk) return;
        let text = tagCarry + chunk;
        tagCarry = '';

        while (text.length > 0) {
          if (!insideThinkTag) {
            const openIdx = text.indexOf('<think>');
            if (openIdx !== -1) {
              const before = text.slice(0, openIdx);
              if (before) res.write(`data: ${JSON.stringify({ delta: before })}\n\n`);
              insideThinkTag = true;
              text = text.slice(openIdx + 7);
              continue;
            }
            const partialOpen = text.lastIndexOf('<');
            if (partialOpen !== -1 && '<think>'.startsWith(text.slice(partialOpen))) {
              const safe = text.slice(0, partialOpen);
              if (safe) res.write(`data: ${JSON.stringify({ delta: safe })}\n\n`);
              tagCarry = text.slice(partialOpen);
              break;
            }
            res.write(`data: ${JSON.stringify({ delta: text })}\n\n`);
            break;
          } else {
            const closeIdx = text.indexOf('</think>');
            if (closeIdx !== -1) {
              const inner = text.slice(0, closeIdx);
              if (inner) res.write(`data: ${JSON.stringify({ reasoningDelta: inner })}\n\n`);
              insideThinkTag = false;
              text = text.slice(closeIdx + 8);
              continue;
            }
            const partialClose = text.lastIndexOf('<');
            if (partialClose !== -1 && '</think>'.startsWith(text.slice(partialClose))) {
              const safe = text.slice(0, partialClose);
              if (safe) res.write(`data: ${JSON.stringify({ reasoningDelta: safe })}\n\n`);
              tagCarry = text.slice(partialClose);
              break;
            }
            res.write(`data: ${JSON.stringify({ reasoningDelta: text })}\n\n`);
            break;
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          completion.observe(payload);
          if (payload === '[DONE]') continue;

          try {
            if (protocol === 'anthropic') {
              const parsed = JSON.parse(payload) as {
                type?: string;
                delta?: { type?: string; text?: string; thinking?: string };
                error?: { message?: string };
              };
              if (parsed.type === 'error' || parsed.error?.message) {
                res.write(`data: ${JSON.stringify({ error: parsed.error?.message || 'Anthropic Stream-Fehler' })}\n\n`);
                break;
              }
              if (parsed.type === 'content_block_delta' && parsed.delta) {
                if (parsed.delta.type === 'thinking_delta' && typeof parsed.delta.thinking === 'string' && parsed.delta.thinking) {
                  res.write(`data: ${JSON.stringify({ reasoningDelta: parsed.delta.thinking })}\n\n`);
                } else if (parsed.delta.type === 'text_delta' && typeof parsed.delta.text === 'string' && parsed.delta.text) {
                  emitContentWithThinkSplit(parsed.delta.text);
                }
              }
            } else {
              const parsed = JSON.parse(payload) as {
                choices?: Array<{
                  delta?: { content?: string; reasoning_content?: string; reasoning?: string };
                }>;
                error?: { message?: string };
              };
              if (parsed.error?.message) {
                res.write(`data: ${JSON.stringify({ error: parsed.error.message })}\n\n`);
                break;
              }
              const d = parsed.choices?.[0]?.delta;
              const r = d?.reasoning_content ?? d?.reasoning;
              if (typeof r === 'string' && r.length > 0) {
                res.write(`data: ${JSON.stringify({ reasoningDelta: r })}\n\n`);
              }
              if (typeof d?.content === 'string' && d.content.length > 0) {
                emitContentWithThinkSplit(d.content);
              }
            }
          } catch {
            // Ignore malformed SSE comment/keepalive frames
          }
        }
      }

      if (tagCarry && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(insideThinkTag ? { reasoningDelta: tagCarry } : { delta: tagCarry })}\n\n`);
        tagCarry = '';
      }

      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(completion.complete() ? { done: true, model: targetModel } : { error: 'Unvollständige Antwort.' })}\n\n`);
        res.end();
      }
    } catch (err) {
      if (err instanceof OutboundUrlError && !res.headersSent) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      const message = err instanceof Error ? err.message : `Verbindungsfehler zu ${def.name}.`;
      if (!res.headersSent) {
        res.status(502).json({ error: message });
      } else if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
        res.end();
      }
    }
  });

  app.get('/api/chats', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    const { before, id } = req.query;
    const cursor = typeof before === 'string' && Number.isFinite(Date.parse(before)) && typeof id === 'string'
      ? { updatedAt: before, id } : null;
    const rows = readChats(sid);
    const page = cursor ? rows.filter(row => compareChats(row, cursor) > 0) : rows;
    res.json({ sessions: page.slice(0, CHAT_PAGE_SIZE) });
  });

  app.put('/api/chats/:id', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    const paramId = req.params.id;
    if (!/^[a-zA-Z0-9_-]{4,80}$/.test(paramId)) {
      res.status(400).json({ error: 'Ungültige Chat-ID.' });
      return;
    }
    const candidate = sanitizeChatSession({ ...(req.body || {}), id: paramId });
    if (!candidate) {
      res.status(400).json({ error: 'Ungültiges Chat-Format.' });
      return;
    }
    const existing = readChats(sid);
    const current = existing.find(row => row.id === paramId);
    const expected = req.headers['x-uxz-chat-version'];
    if (expected !== (current?.updatedAt ?? 'new') || !Number.isFinite(Date.parse(candidate.updatedAt))
        || (current && Date.parse(candidate.updatedAt) <= Date.parse(current.updatedAt))) {
      res.status(409).json({ error: 'Chat wurde zwischenzeitlich geändert.' });
      return;
    }
    const next = [candidate, ...existing.filter((s) => s.id !== paramId)];
    writeChats(sid, next);
    res.json({ session: candidate, sessions: next.slice(0, 40) });
  });

  app.delete('/api/chats/:id', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    const paramId = req.params.id;
    const existing = readChats(sid);
    const next = existing.filter((s) => s.id !== paramId);
    writeChats(sid, next);
    res.json({ sessions: next.slice(0, CHAT_PAGE_SIZE) });
  });

  app.delete('/api/chats', (req: Request, res: Response) => {
    const sid = ensureSessionId(req, res);
    writeChats(sid, []);
    res.json({ sessions: [] });
  });

  if (IS_PROD) {
    const distDir = path.join(__dirname, 'dist');
    const compressibleExts = new Set(['.html', '.js', '.css', '.svg', '.json']);
    app.use((req: Request, res: Response, next: NextFunction) => {
      const accept = (req.headers['accept-encoding'] || '').toLowerCase();
      if ((req.method !== 'GET' && req.method !== 'HEAD') || !accept.includes('gzip')) {
        next();
        return;
      }
      const reqPath = req.path === '/' ? '/index.html' : req.path;
      const ext = path.extname(reqPath).toLowerCase();
      if (!compressibleExts.has(ext)) {
        next();
        return;
      }
      const resolved = path.resolve(distDir, reqPath.replace(/^\/+/, ''));
      if (!resolved.startsWith(distDir + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
        next();
        return;
      }
      const mimeMap: Record<string, string> = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
      };
      res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      if (reqPath.startsWith('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
      fs.createReadStream(resolved).pipe(zlib.createGzip()).pipe(res);
    });
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ÜxzWrite & Translate server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ÜxzWrite & Translate server:', err);
  process.exit(1);
});
