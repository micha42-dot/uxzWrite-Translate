import type { ChatSearchSource, SearchProviderId, SearchStatusInfo } from '../types';
import { LANGSEARCH_URL } from '../../supabase/functions/_shared/langSearch.ts';

export interface SearchProviderDefinition {
  id: SearchProviderId;
  name: string;
  shortName: string;
  defaultUrl: string;
  keyPlaceholder: string;
  docsUrl: string;
  hasFreeTier: boolean;
  optionalKey?: boolean;
  corsFriendlyStatic?: boolean;
  descriptionDe: string;
  descriptionEn: string;
}

export const SEARCH_PROVIDERS: SearchProviderDefinition[] = [
  {
    id: 'tavily',
    name: 'Tavily AI Search',
    shortName: 'TAVILY',
    defaultUrl: 'https://api.tavily.com/search',
    keyPlaceholder: 'tvly-...',
    docsUrl: 'https://app.tavily.com/home',
    hasFreeTier: true,
    corsFriendlyStatic: true,
    descriptionDe:
      'Für KI-Chats optimierte Websuche mit kompakten Textauszügen (1.000 gratis Suchen/Monat). Funktioniert auch rein im Browser.',
    descriptionEn:
      'AI-native search returning clean excerpts & citations (1,000 free searches/month). Works directly in browser & server mode.',
  },
  {
    id: 'brave',
    name: 'Brave Search',
    shortName: 'BRAVE',
    defaultUrl: 'https://api.search.brave.com/res/v1/web/search',
    keyPlaceholder: 'BSA...',
    docsUrl: 'https://api-dashboard.search.brave.com/app/keys',
    hasFreeTier: true,
    corsFriendlyStatic: false,
    descriptionDe:
      'Unabhängiger Web-Index von Brave (2.000 gratis Suchen/Monat). Im Server-Modus direkt nutzbar.',
    descriptionEn:
      'Independent Brave web search index (2,000 free searches/month). Best used via Node server proxy.',
  },
  {
    id: 'serper',
    name: 'Serper.dev (Google)',
    shortName: 'SERPER',
    defaultUrl: 'https://google.serper.dev/search',
    keyPlaceholder: '...',
    docsUrl: 'https://serper.dev/api-key',
    hasFreeTier: true,
    corsFriendlyStatic: true,
    descriptionDe:
      'Schnelle Google-Suchergebnisse als JSON-API (2.500 gratis Anfragen zum Start).',
    descriptionEn:
      'Fast Google Search JSON API (2,500 free starter queries).',
  },
  {
    id: 'exa',
    name: 'Exa Search',
    shortName: 'EXA',
    defaultUrl: 'https://api.exa.ai/search',
    keyPlaceholder: '...',
    docsUrl: 'https://dashboard.exa.ai/api-keys',
    hasFreeTier: true,
    corsFriendlyStatic: false,
    descriptionDe:
      'Semantische Recherche-Suche für Fachartikel, Dokumentation und tiefgehende Quellen.',
    descriptionEn:
      'Semantic neural web search ideal for technical docs, papers, and deep research.',
  },
  {
    id: 'langsearch',
    name: 'LangSearch',
    shortName: 'LANGSEARCH',
    defaultUrl: LANGSEARCH_URL,
    keyPlaceholder: 'LangSearch API key',
    docsUrl: 'https://langsearch.com/dashboard',
    hasFreeTier: true,
    corsFriendlyStatic: false,
    descriptionDe: 'Kostenlose Websuche mit Quellenauszügen und täglichem Tokenkontingent.',
    descriptionEn: 'Free web search with source snippets and a daily token allowance.',
  },
  {
    id: 'searxng',
    name: 'SearXNG (Open Source / Self-Hosted)',
    shortName: 'SEARXNG',
    defaultUrl: 'http://localhost:8080',
    keyPlaceholder: 'optional',
    docsUrl: 'https://docs.searxng.org/dev/search_api.html',
    hasFreeTier: true,
    optionalKey: true,
    corsFriendlyStatic: true,
    descriptionDe:
      'Eigene Open-Source-Metasuchmaschine ohne Tracking (JSON-API muss auf der Instanz aktiv sein).',
    descriptionEn:
      'Self-hosted open-source metasearch instance without tracking (requires JSON format enabled).',
  },
];

const SEARCH_PROVIDER_MAP = new Map<SearchProviderId, SearchProviderDefinition>(
  SEARCH_PROVIDERS.map((p) => [p.id, p])
);

export const VALID_SEARCH_PROVIDER_IDS = new Set<SearchProviderId>(
  SEARCH_PROVIDERS.map((p) => p.id)
);

export function isValidSearchProviderId(val: unknown): val is SearchProviderId {
  return typeof val === 'string' && VALID_SEARCH_PROVIDER_IDS.has(val as SearchProviderId);
}

export function selectedSearchProviders(status?: SearchStatusInfo, additional?: SearchProviderId[]): SearchProviderId[] {
  if (!status) return [];
  const selected = new Set<SearchProviderId>(status.configured ? [status.provider] : []);
  if (Array.isArray(additional)) {
    for (const id of additional) {
      if (status.configuredProviders.includes(id)) selected.add(id);
    }
  }
  return [...selected];
}

export function mergeSearchSources(groups: ChatSearchSource[][], limit: number): ChatSearchSource[] {
  const merged: ChatSearchSource[] = [];
  const seen = new Set<string>();
  const ranks = Math.max(0, ...groups.map((group) => group.length));
  for (let rank = 0; rank < ranks && merged.length < limit; rank++) {
    for (const group of groups) {
      const source = group[rank];
      if (!source) continue;
      let url: URL;
      try { url = new URL(source.url); } catch { continue; }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
      url.hash = '';
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
      }
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      merged.push(source);
      if (merged.length === limit) break;
    }
  }
  return merged;
}

type SearchResponse = { ok: true; sources: ChatSearchSource[] } | { ok: false; error: string };

export async function searchWithProviders(
  queries: string[],
  providers: SearchProviderId[],
  signal: AbortSignal,
  search: (query: string, count: number, signal: AbortSignal, provider: SearchProviderId) => Promise<SearchResponse>
) {
  const count = queries.length > 1 ? 4 : 5;
  const jobs = queries.flatMap((query) => providers.map((provider) => ({ query, provider })));
  const responses = await Promise.allSettled(jobs.map(({ query, provider }) =>
    search(query, count, AbortSignal.any([signal, AbortSignal.timeout(15000)]), provider)
  ));
  const successes = new Set<SearchProviderId>();
  const failures = new Map<SearchProviderId, string>();
  const groups: ChatSearchSource[][] = [];
  responses.forEach((result, index) => {
    const { provider } = jobs[index];
    if (result.status === 'rejected') {
      failures.set(provider, result.reason instanceof Error ? result.reason.message : String(result.reason));
    } else if (result.value.ok) {
      successes.add(provider);
      groups.push(result.value.sources);
    } else {
      failures.set(provider, result.value.error);
    }
  });
  return { sources: mergeSearchSources(groups, 8), successes: [...successes], failures };
}

export function getSearchProviderDefinition(id?: string | null): SearchProviderDefinition {
  if (id && SEARCH_PROVIDER_MAP.has(id as SearchProviderId)) {
    return SEARCH_PROVIDER_MAP.get(id as SearchProviderId)!;
  }
  return SEARCH_PROVIDER_MAP.get('tavily')!;
}

export function sanitizeSearchApiKey(raw: string): string {
  let cleaned = raw.replace(/[\u200B-\u200D\uFEFF\r\n\t]/g, '').trim();
  cleaned = cleaned
    .replace(/^(TAVILY|BRAVE|BRAVE_SEARCH|SERPER|EXA|LANGSEARCH|SEARXNG)_?(API_KEY|TOKEN)?\s*=\s*/i, '')
    .trim();
  cleaned = cleaned.replace(/^Authorization\s*:\s*/i, '').trim();
  cleaned = cleaned.replace(/^X-Subscription-Token\s*:\s*/i, '').trim();
  cleaned = cleaned.replace(/^X-API-KEY\s*:\s*/i, '').trim();
  cleaned = cleaned.replace(/^Bearer\s+/i, '').trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function normalizeSearxngBaseUrl(raw?: string | null): string {
  const candidate = (raw || '').trim().replace(/\/+$/, '');
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '').replace(/\/search$/i, '')}`;
    }
  } catch {
    // invalid URL
  }
  return '';
}
