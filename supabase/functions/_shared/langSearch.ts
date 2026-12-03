export const LANGSEARCH_URL = 'https://api.langsearch.com/v1/web-search';

export async function searchLangSearch(apiKey: string, query: string, count: number, signal?: AbortSignal) {
  const response = await fetch(LANGSEARCH_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, count }),
    signal: signal ?? AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`LangSearch HTTP ${response.status}`);
  const payload = await response.json() as {
    code: number;
    data?: { webPages?: { value?: Array<{ name?: string; url?: string; snippet?: string }> } };
  };
  if (payload.code !== 200 || !Array.isArray(payload.data?.webPages?.value)) {
    throw new Error(`LangSearch API error (${payload.code ?? 'invalid response'})`);
  }
  return payload.data.webPages.value
    .filter((hit) => typeof hit?.url === 'string' && /^https?:\/\//i.test(hit.url))
    .slice(0, count)
    .map((hit) => ({
      title: (hit.name || hit.url!).slice(0, 200),
      url: hit.url!,
      snippet: (hit.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 500),
    }));
}
