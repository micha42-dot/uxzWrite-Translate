import type { SearchProviderId } from '../types';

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

export function getSearchProviderDefinition(id?: string | null): SearchProviderDefinition {
  if (id && SEARCH_PROVIDER_MAP.has(id as SearchProviderId)) {
    return SEARCH_PROVIDER_MAP.get(id as SearchProviderId)!;
  }
  return SEARCH_PROVIDER_MAP.get('tavily')!;
}

export function sanitizeSearchApiKey(raw: string): string {
  let cleaned = raw.replace(/[\u200B-\u200D\uFEFF\r\n\t]/g, '').trim();
  cleaned = cleaned
    .replace(/^(TAVILY|BRAVE|BRAVE_SEARCH|SERPER|EXA|SEARXNG)_?(API_KEY|TOKEN)?\s*=\s*/i, '')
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
