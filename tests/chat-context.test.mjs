import assert from 'node:assert/strict';
import test from 'node:test';
import { chatTurnContent, documentRanges, forkChat, isBareFollowUp, modelHistory, parseSearchPlan, researchContext } from '../src/lib/chatContext.ts';

const article = { role: 'user', content: 'Prüfe den Beitrag zum Buchmarkt. Der Umsatz stieg um 42 Prozent.' };
const source = { title: 'Jahresbericht', url: 'https://example.org/bericht', snippet: 'Vergleichswert: 42 Prozent.' };
const review = { role: 'assistant', content: 'Die Zahl ist belegt [1].', sources: [source] };
const confirmation = { role: 'user', content: 'Stimmt das so?' };

test('a confirmation carries the original claim, verdict and evidence into both requests', () => {
  const history = [article, review];
  const planner = researchContext(history, confirmation);
  const answer = JSON.stringify(modelHistory(history, confirmation, ''));
  for (const payload of [planner, answer]) {
    for (const text of ['Buchmarkt', 'Die Zahl ist belegt', source.url, source.snippet]) assert.ok(payload.includes(text));
  }
});

test('literal confirmations are never search queries, substantive queries survive', () => {
  for (const q of ['Stimmt das so?', 'Und stimmt das jetzt so?', 'Ist das korrekt?', '“Are you sure?”']) {
    assert.ok(isBareFollowUp(q));
    assert.deepEqual(parseSearchPlan([q]), []);
  }
  assert.deepEqual(parseSearchPlan(['Stimmt das so?', 'Buchmarkt Österreich Umsatz']), ['Buchmarkt Österreich Umsatz']);
  assert.deepEqual(parseSearchPlan([]), []);
  assert.equal(parseSearchPlan('Stimmt das so?'), null);
});

test('the active answer version supplies its own evidence', () => {
  const reply = { ...review, versions: [{ content: 'Korrektur', sources: [] }], activeVersionIndex: 0 };
  assert.equal(chatTurnContent(reply, ''), 'Korrektur');
});

test('document excerpts include opening, a relevant interior passage, and ending within budget', () => {
  const text = 'Einleitung. ' + 'Absatz. '.repeat(4500) + 'Sonderausgabe' + ' Absatz.'.repeat(8000) + ' Fazit.';
  const ranges = documentRanges(text, 'Was steht zur Sonderausgabe?', 6000);
  const excerpts = ranges.map(([a, b]) => text.slice(a, b)).join('');
  assert.ok(excerpts.startsWith('Einleitung.'));
  assert.ok(excerpts.endsWith('Fazit.'));
  assert.match(excerpts, /Sonderausgabe/);
  assert.ok(excerpts.length <= 6000);
});

test('the working document remains available across a long discussion', () => {
  const first = { role: 'user', content: 'Artikelentwurf. ' + article.content.repeat(6) };
  const history = [first, ...Array.from({ length: 64 }, (_, i) => i % 2 ? { role: 'user', content: 'Weiter?' } : review)];
  assert.match(modelHistory(history, confirmation, '')[0].content, /Artikelentwurf/);
  assert.match(researchContext(history, confirmation), /Artikelentwurf/);
});

test('forking assigns a new storage key and preserves the original continuation', () => {
  const original = { id: 'chat_original', title: 'Buchmarkt', messages: [article, review, confirmation] };
  const branch = { ...forkChat(original, false), messages: [article, review] };
  assert.notEqual(branch.id, original.id);
  assert.match(branch.title, /Buchmarkt/);
  assert.equal(original.messages.at(-1), confirmation);
});
