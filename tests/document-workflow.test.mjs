import assert from 'node:assert/strict';
import test from 'node:test';
import { correctionInput, correctionIssue, correctDocument } from '../src/lib/fullCorrection.ts';
import { modelHistory, researchContext } from '../src/lib/chatContext.ts';
import { checkFacts } from '../src/lib/factCheck.ts';

const original = 'Die Frist endet am Montag.';
const revision = day => 'Die Frist endet am ' + day + '.';
const reply = day => ({ role: 'assistant', content: '## Korrigierte Fassung\n' + revision(day) });
const history = [
  { role: 'user', content: 'Faktencheck', attachments: [{ content: original }] },
  { role: 'assistant', versions: [{ ...reply('Dienstag'), content: 'Offen bleibt die Uhrzeit.\n' + reply('Dienstag').content }, reply('Freitag')], activeVersionIndex: 0 },
  { role: 'user', content: 'Korrigiere noch einmal' }, reply('Mittwoch'),
  { ...reply('Donnerstag'), interrupted: true },
];

test('active revisions, original, explicit previous version and a new document', () => {
  const edit = content => correctionInput({ content }, history)?.text;
  assert.equal(edit('Überarbeite die korrigierte Fassung noch einmal.'), revision('Mittwoch'));
  assert.equal(edit('Korrigiere den Text. Wichtig: Lass das Zitat stehen.'), revision('Mittwoch'));
  assert.equal(edit('Korrigiere die vorherige Fassung.'), revision('Dienstag'));
  assert.equal(edit('Korrigiere Version 1.'), revision('Dienstag'));
  assert.equal(edit('Korrigiere den Originaltext.'), original);
  assert.equal(edit('Prüfe diesen Beitrag auf Fakten:'), revision('Mittwoch'));
  assert.equal(edit('Prüfe die Fakten zum Buchmarkt.'), undefined);
  assert.equal(edit('Korrigiere:\nEin neuer Beitrag.'), 'Ein neuer Beitrag.');
});

test('a passage and a literal follow-up do not take over a full article', async () => {
  const turns = [...history, { role: 'user', content: 'Korrigiere nur den ersten Satz.' }, reply('Freitag')];
  assert.equal(correctionInput({ content: 'Mach bitte einen Faktencheck.' }, turns).text, revision('Mittwoch'));
  const checked = await checkFacts(original, options({
    request: async () => JSON.stringify({ sections: [{ id: 1, claims: [{ text: original, query: 'Stimmt das so?' }] }] }),
    search: async () => assert.fail('literal search'),
  }));
  assert.match(checked.notes, /Offen/);
  assert.doesNotMatch(checked.notes, /fehlgeschlagen/);
});

test('unchanged editor snapshot does not rewind a revision, manual edits take priority', () => {
  const msg = { role: 'user', content: 'Korrigiere den Text', correctionDraft: original };
  const turns = [msg, reply('Dienstag')];
  assert.equal(correctionInput(msg, turns).text, revision('Dienstag'));
  assert.equal(correctionInput({ ...msg, correctionDraft: 'Neue Eingabe.' }, turns).text, 'Neue Eingabe.');
});

test('recent revision and unresolved claims survive long conversations', () => {
  const long = [...history, ...Array.from({ length: 70 }, () => ({ role: 'user', content: 'Weiter?' }))];
  const msg = { role: 'user', content: 'Stimmt das so?' };
  for (const context of [researchContext(long, msg), JSON.stringify(modelHistory(long, msg, ''))]) {
    assert.match(context, /Mittwoch/);
    assert.match(context, /Uhrzeit/);
    assert.doesNotMatch(context, /Freitag|Donnerstag/);
  }
});

test('targeted proofreading retry and explicit fallback retain all original paragraphs', async () => {
  const source = 'Titel\n\nAda Lovelace schrieb 1843 darüber.\nEnde.';
  const requests = [], warnings = [];
  const result = await correctDocument(source, new AbortController().signal, async rows => {
    requests.push(rows.map(r => r.id));
    return JSON.stringify({ sections: rows.map(r => ({ ...r, text: r.text.replace('1843', '1844') })) });
  }, () => {}, 'missing', (id, issue) => warnings.push([id, issue]));
  assert.equal(result, source);
  assert.deepEqual(requests, [[1, 2, 3], [2]]);
  assert.deepEqual(warnings, [[2, 'numbers']]);
  assert.equal(correctionIssue('x'.repeat(2000), 'Kurz.'), 'length');
  assert.equal(correctionIssue('Er sagte „Hallo“ zu ihr.', 'Er sagte „Guten Tag“ zu ihr.'), 'quotation');
  assert.equal(correctionIssue('Ada Lovelace schrieb darüber.', 'Die Autorin schrieb darüber.'), 'name');
});

const source = { title: 'Amt', url: 'https://example.org/amt', snippet: 'Die Frist endet am Dienstag.' };
function options(overrides = {}) {
  return {
    english: false, signal: new AbortController().signal, update: () => {},
    search: async () => [source],
    request: async (_, { sections }) => JSON.stringify(sections ? {
      sections: sections.map(({ id, text }) => ({ id, claims: [{ text, query: 'Amt Frist' }] })),
    } : { status: 'correction', reason: 'Frist laut Amt', from: 'Montag', to: 'Dienstag', evidence: [{ id: 1, quote: source.snippet }] }),
    ...overrides,
  };
}

test('research covers the complete long article, deduplicates searches and uses global references', async () => {
  const text = ('Ein beliebiger Absatz ohne Fakten.\n').repeat(2600) + original + '\n' + original;
  const visited = [], queries = [];
  const checked = await checkFacts(text, options({
    request: async (prompt, data) => {
      if (!data.sections) return options().request(prompt, data);
      return JSON.stringify({ sections: data.sections.map(({ id, text }) => {
        visited.push(id);
        return { id, claims: text === original ? [{ text, query: 'Amt Frist' }] : [] };
      }) });
    },
    search: async query => { queries.push(query); return [source]; },
  }));
  assert.equal(visited.length, 2602);
  assert.equal(checked.text, text.replaceAll('Montag', 'Dienstag'));
  assert.deepEqual(queries, ['Amt Frist']);
  assert.deepEqual(checked.sources, [source]);
  assert.equal(checked.notes.match(/\[1\]/g).length, 2);
});

test('unsupported references, fabricated excerpts, offline mode and failed search leave claims open', async () => {
  for (const override of [
    { search: undefined }, { search: async () => { throw Error('offline'); } },
    { search: async () => [] },
    { search: async () => [{ ...source, snippet: 'Hier steht etwas anderes.' }] },
    { request: async (p, d) => d.sections ? options().request(p, d) : JSON.stringify({ status: 'supported', reason: 'ja', evidence: [{ id: 2, quote: source.snippet }] }) },
  ]) {
    const checked = await checkFacts(original, options(override));
    assert.match(checked.notes, /Offen/);
    assert.equal(checked.text, original);
    assert.equal(checked.sources.length, 0);
  }
});

test('contradictions and quoted text are not silently rewritten', async () => {
  const other = { ...source, url: 'https://example.org/other', snippet: original };
  const checked = await checkFacts(original, options({
    search: async () => [source, other],
    request: async (p, d) => d.sections ? options().request(p, d) : JSON.stringify({
      status: 'conflict', reason: 'Abweichung', evidence: [{ id: 1, quote: source.snippet }, { id: 2, quote: original }],
    }),
  }));
  assert.match(checked.notes, /Widersprüchliche Quellen.*\[1\] \[2\]/);
  assert.equal(checked.text, original);
  const quoted = '„' + original + '“';
  assert.equal((await checkFacts(quoted, options())).text, quoted);
});

test('proofreading cannot rewind a supported correction and partial numeric matches are rejected', async () => {
  const checked = await checkFacts(original, options());
  const skipped = [];
  const output = await correctDocument(checked.text, new AbortController().signal,
    async () => JSON.stringify({ sections: [{ id: 1, text: original }] }), () => {}, 'missing',
    (id, issue) => skipped.push([id, issue]), checked.protectedTerms);
  assert.equal(output, revision('Dienstag'));
  assert.deepEqual(skipped, [[1, 'fact']]);
  const partial = await checkFacts('Es waren 40 Personen.', options({
    search: async () => [{ ...source, snippet: 'Es waren 420 Personen.' }],
    request: async (p, d) => d.sections ? options().request(p, d) : JSON.stringify({
      status: 'correction', reason: 'Angabe', from: '40', to: '42', evidence: [{ id: 1, quote: 'Es waren 420 Personen.' }],
    }),
  }));
  assert.equal(partial.text, 'Es waren 40 Personen.');
  assert.match(partial.notes, /Manuell prüfen/);
  for (const quote of ['Es waren 42', 'Es waren 420 Personen.']) {
    const unsupported = await checkFacts('Es waren 42 Personen.', options({
      search: async () => [{ ...source, snippet: 'Es waren 420 Personen.' }],
      request: async (p, d) => d.sections ? options().request(p, d) : JSON.stringify({
        status: 'supported', reason: 'Angabe', evidence: [{ id: 1, quote }],
      }),
    }));
    assert.match(unsupported.notes, /Offen/);
  }
});

test('missing extraction is retried and flagged, cancellation interrupts research', async () => {
  let attempts = 0;
  const checked = await checkFacts(original, options({ request: async () => { attempts++; return '{}'; } }));
  assert.equal(attempts, 2);
  assert.match(checked.notes, /Nicht geprüft/);
  const controller = new AbortController();
  await assert.rejects(checkFacts(original, options({
    signal: controller.signal, search: async () => { controller.abort(); return []; },
  })), { name: 'AbortError' });
});
