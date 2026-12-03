import assert from 'node:assert/strict';
import test from 'node:test';
import { getSearchProviderDefinition, searchWithProviders, selectedSearchProviders } from '../src/lib/searchProviders.ts';
import { searchLangSearch } from '../supabase/functions/_shared/langSearch.ts';

const source = (url) => ({ title: url, url, snippet: '' });

test('existing settings use one provider and only configured extras can be queried', () => {
  const status = { configured: true, provider: 'tavily', configuredProviders: ['langsearch', 'tavily'] };
  assert.deepEqual(selectedSearchProviders(status), ['tavily']);
  assert.deepEqual(selectedSearchProviders(status, ['tavily', 'langsearch', 'brave']), ['tavily', 'langsearch']);
  assert.deepEqual(selectedSearchProviders({ ...status, configured: false }, ['langsearch']), ['langsearch']);
});

test('parallel search starts all requests and interleaves unique sources after a partial failure', async () => {
  const requests = [];
  const search = (query, count, signal, provider) => new Promise((resolve) => {
    requests.push({ query, count, provider, resolve });
  });
  const pending = searchWithProviders(['query'], ['tavily', 'langsearch', 'brave'], new AbortController().signal, search);
  assert.deepEqual(requests.map((r) => [r.provider, r.query, r.count]), [
    ['tavily', 'query', 5], ['langsearch', 'query', 5], ['brave', 'query', 5],
  ]);
  const hits = Array.from({ length: 10 }, (_, i) => source(`https://example.org/${i}`));
  requests[1].resolve({ ok: true, sources: [hits[5], source(hits[0].url + '?utm_source=test#article'), ...hits.slice(6)] });
  requests[2].resolve({ ok: false, error: 'HTTP 429' });
  requests[0].resolve({ ok: true, sources: hits.slice(0, 5) });
  const result = await pending;
  assert.deepEqual(result.sources, [hits[0], hits[5], hits[1], hits[2], hits[6], hits[3], hits[7], hits[4]]);
  assert.deepEqual(result.successes, ['tavily', 'langsearch']);
  assert.deepEqual([...result.failures], [['brave', 'HTTP 429']]);
});

test('cancellation reaches every provider for every planned query', async () => {
  const abort = new AbortController();
  const calls = [];
  const result = searchWithProviders(['one', 'two'], ['langsearch', 'exa'], abort.signal,
    (query, count, signal, provider) => new Promise((resolve, reject) => {
      calls.push([query, count, provider]);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
  abort.abort();
  assert.equal(calls.length, 4);
  assert.deepEqual((await result).successes, []);
});

test('LangSearch uses authenticated snippet search and maps results to citations', async (t) => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, getSearchProviderDefinition('langsearch').defaultUrl);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer fixture');
    assert.equal(init.signal, signal);
    assert.deepEqual(JSON.parse(init.body), { query: 'example', count: 1 });
    return Response.json({ code: 200, data: { webPages: { value: [
      { url: 'file:///unusable' },
      { name: 'Source', url: 'https://example.org', snippet: 'search  result' },
    ] } } });
  });
  assert.deepEqual(await searchLangSearch('fixture', 'example', 1, signal),
    [{ title: 'Source', url: 'https://example.org', snippet: 'search result' }]);
  fetch.mock.mockImplementation(async () => Response.json({ code: 200, data: { webPages: { value: [] } } }));
  assert.deepEqual(await searchLangSearch('fixture', 'example', 1), []);
  fetch.mock.mockImplementation(async () => Response.json({ code: 429 }));
  await assert.rejects(searchLangSearch('fixture', 'example', 1), /429/);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 401 }));
  await assert.rejects(searchLangSearch('fixture', 'example', 1), /401/);
});
