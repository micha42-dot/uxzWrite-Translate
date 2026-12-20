import assert from 'node:assert/strict';
import test from 'node:test';
import { correctionInput, correctionIssue, documentHistory, correctDocument } from '../src/lib/fullCorrection.ts';
import { researchJournal } from '../src/lib/research.ts';
import { changesBetween, acceptChanges } from '../src/lib/documentChanges.ts';
import { checkFacts } from '../src/lib/factCheck.ts';

const article = 'Der Umsatz stieg um 42 Prozent.';

test('editorial decisions and saved versions are scoped to one article', () => {
  const history = [...turns, { role: 'user', documentRole: 'decision', content: 'Quelle nennen.' },
    { role: 'user', documentRole: 'saved', correctionDraft: 'Neue Fassung.', content: 'Gespeichert' }];
  const doc = documentHistory(history);
  assert.deepEqual(doc.decisions, ['Quelle nennen.']);
  assert.equal(doc.current, 'Neue Fassung.');
  assert.equal(doc.original, article);
  assert.deepEqual(documentHistory([...history, { role: 'user', content: 'Korrigiere: Ein anderer Text.' }]).decisions, []);
});

test('reviewing individual edits preserves layout and untouched content', () => {
  const before = 'Titel\n\n  A und B.\n';
  const after = 'Titel\n\n  C und D.\n';
  const parts = changesBetween(before, after);
  assert.equal(acceptChanges(parts, new Set()), before);
  assert.equal(acceptChanges(parts, new Set([parts.findIndex(p => p.changed)])), 'Titel\n\n  C und B.\n');
  assert.equal(acceptChanges(parts, new Set(parts.keys())), after);
});

test('independent meaning audit rejects a plausible rewrite, keeps the original and reports the section', async () => {
  const rejected = [];
  const result = await correctDocument('Das Mittel ist erlaubt.', new AbortController().signal,
    async () => JSON.stringify({ sections: [{ id: 1, text: 'Das Mittel ist verboten.' }] }),
    () => {}, 'incomplete', (...args) => rejected.push(args), [], async () => []);
  assert.equal(result, 'Das Mittel ist erlaubt.');
  assert.deepEqual(rejected, [[1, 'meaning']]);
});
const turns = [
  { role: 'user', content: 'Korrigiere: ' + article },
  { role: 'assistant', content: '## Korrigierte Fassung\n' + article },
  { role: 'user', content: 'Prüfe nur diesen Satz: Der Gewinn stieg.' },
  { role: 'assistant', content: 'Ja.' },
];
test('a pasted sentence does not become the article, general questions ignore an open editor', () => {
  assert.equal(correctionInput({ content: 'Korrigiere den ganzen Beitrag.' }, turns).text, article);
  assert.equal(correctionInput({ content: 'Prüfe die Fakten zum Buchmarkt.', correctionDraft: article }, []), null);
});

test('qualifiers, inversions and negations survive proofreading', () => {
  for (const word of ['nicht', 'angeblich', 'bislang', 'mutmaßlich', 'möglicherweise', 'vermutlich']) {
    assert.equal(correctionIssue('Das Medikament ist ' + word + ' zugelassen.', 'Das Medikament ist zugelassen.'), 'meaning');
  }
  assert.equal(correctionIssue('It is not approved.', 'It is approved.'), 'meaning');
  assert.equal(correctionIssue(article, article.replace('stieg', 'sank')), 'meaning');
});

function fixture(snippet, status = 'supported') {
  return {
    english: false, signal: new AbortController().signal, update: () => {},
    search: async () => [{ url: 'https://example.org/report', title: 'Bilanz', snippet }],
    request: async (_, data) => JSON.stringify(data.sections ? {
      sections: data.sections.map(({ id, text }) => ({ id, claims: [{ text, query: 'Bilanz' }] })),
    } : { status, reason: 'Bilanz', from: '42', to: '27', evidence: [{ id: 1, quote: snippet }] }),
  };
}
test('deep research checks the actual provider text and requires independent support', async () => {
  const f = fixture(article);
  for (const approved of [true, false]) {
    let audits = 0;
    const checked = await checkFacts(article, {
      ...f, mode: 'deep', search: async () => [{ title: 'Bilanz', url: 'https://example.org', snippet: 'Vorschau', pageText: article }],
      request: async (p, d) => {
        if (!d.statement) return f.request(p, d);
        audits++;
        return JSON.stringify({ supported: approved, time: true, measure: true, entity: true, meaning: true });
      },
    });
    assert.equal(audits, 1);
    assert.equal(checked.notes.includes('**Belegt**'), approved);
    assert.equal(checked.sources[0]?.pageText, undefined);
  }
});

test('resume reuses completed claims only in the same scope and within 24 hours', async () => {
  const f = fixture(article);
  const journal = researchJournal('session A');
  await checkFacts(article, { ...f, journal });
  const raw = journal.snapshot();
  const restored = researchJournal('session A', raw);
  const fail = async () => assert.fail('Unexpected provider call');
  const checked = await checkFacts(article, { ...f, journal: restored, search: fail, request: fail });
  assert.match(checked.notes, /Belegt/);
  assert.equal(checked.sources[0].reused, true);
  assert.equal(researchJournal('session B', raw).records.size, 0);
  assert.equal(researchJournal('session A', JSON.stringify({ ...JSON.parse(raw), created: 0 })).records.size, 0);
  const requested = [];
  await checkFacts(article + '\nWeitere Angaben.', { ...f, journal: restored, request: async (p,d) => {
    if (d.sections) requested.push(...d.sections.map(s => s.text));
    return f.request(p,d);
  } });
  assert.deepEqual(requested, ['Weitere Angaben.']);
});
test('a different metric, direction or unit cannot confirm a claim or change the text', async () => {
  for (const [quote, status] of [['Der Gewinn sank um 42 Millionen Euro.', 'supported'],
    ['Der Gewinn sank um 27 Millionen Euro.', 'correction'], ['Der Umsatz stieg um 42 Millionen Euro.', 'supported']]) {
    const checked = await checkFacts(article, fixture(quote, status));
    assert.equal(checked.text, article);
    assert.doesNotMatch(checked.notes, /\*\*(Belegt|Korrigiert)\*\*/);
  }
});
