import assert from 'node:assert/strict';
import test from 'node:test';
import { startsTask, taskHistory } from '../src/lib/taskContext.ts';
import { modelHistory, researchContext } from '../src/lib/chatContext.ts';
import { correctionInput, documentHistory } from '../src/lib/fullCorrection.ts';

const user = (content, extra = {}) => ({ role: 'user', content, ...extra });
const gpu = [
  user('Faktencheck: Nvidia produziert Grafikchips.'),
  { role: 'assistant', content: 'Belegt [1].\n## Korrigierte Fassung\nNvidia produziert Grafikchips.',
    sources: [{ title: 'Chipbericht', url: 'https://example.org/gpu', snippet: 'Grafikchips' }], researchCache: 'old-cache' },
  user('Nur US-Zahlen verwenden.', { documentRole: 'decision' }),
];
const cars = 'München fördert E-Autos.';
const check = user('Faktencheck: ' + cars);
const followUp = user('Stimmt das so?');

function assertIsolated(history, latest) {
  for (const context of [researchContext(history, latest), JSON.stringify(modelHistory(history, latest, ''))]) {
    assert.doesNotMatch(context, /Nvidia|Chipbericht|US-Zahlen|example.org\/gpu/);
  }
}

test('standalone questions, new articles and attachments exclude the old subject from both requests', () => {
  for (const next of [check, user('Wie viele E-Autos gibt es in München?'), user('Münchner E-Autos'),
    user('Schreib einen Artikel über Münchner E-Autos.'), user('Prüfe den Artikel über Münchner E-Autos auf Fakten.'),
    user('Prüfe diese Datei', { attachments: [{ name: 'verkehr.txt', content: cars }] }),
    user('Neue Aufgabe: Erkläre Grafikchips.'), user('How many electric cars are registered in Munich?')]) {
    assert.equal(startsTask(gpu, next), true, next.content);
    assertIsolated(gpu, next);
  }
  assert.equal(correctionInput(user('Prüfe den Artikel über Münchner E-Autos auf Fakten.'), gpu), null);
  assert.equal(correctionInput(check, gpu).text, cars);
});

test('confirmation and later revisions use only the new draft, findings and sources', () => {
  const turns = [...gpu, check, { role: 'assistant', content: 'Offen [1].\n## Korrigierte Fassung\n' + cars,
    sources: [{ title: 'Rathaus', url: 'https://example.org/verkehr', snippet: 'E-Autos' }] }];
  assertIsolated(turns, followUp);
  for (const value of [researchContext(turns, followUp), JSON.stringify(modelHistory(turns, followUp, ''))]) {
    assert.match(value, /München/);
    assert.match(value, /Rathaus/);
  }
  assert.equal(correctionInput(user('Korrigiere den ganzen Text.'), turns).text, cars);
  assert.deepEqual(documentHistory(turns).decisions, []);
  assert.equal(turns.length, 5);
});

test('a short pasted article followed by a separate request becomes the working text', () => {
  const text = 'Münchner E-Autos\n\nDie Stadt fördert den Bau neuer Ladesäulen.';
  const turns = [...gpu, user(text), { role: 'assistant', content: 'Was soll ich prüfen?' }];
  const request = user('Prüfe diesen Beitrag auf Fakten.');
  assertIsolated(turns, request);
  assert.equal(correctionInput(request, turns).text, text);
  assert.equal(documentHistory(turns).original, text);
});

test('short follow-ups, editorial instructions and explicit comparisons preserve the conversation', () => {
  for (const q of ['Stimmt das so?', 'Warum hast du das geändert?', 'Wie kommst du darauf?', 'Welche Aussagen sind noch offen?',
    'Welche Quellen hast du verwendet?', 'Ist die Zahl korrekt?', 'Fasse den Text zusammen', 'Schreib eine Überschrift für den Text',
    'Prüfe die Fakten zur Aussage.', 'Überarbeite den Text.', 'Wie hoch ist der Umsatz von Nvidia?', 'Are you sure?']) {
    assert.equal(startsTask(gpu, user(q)), false, q);
  }
  const comparison = user('Vergleiche das mit dem vorherigen Artikel.', { attachments: [{ name: 'vergleich.txt', content: cars }] });
  assert.match(researchContext(gpu, comparison), /Nvidia/);
});

test('manual boundaries survive serialization and limit both old and new branches', () => {
  assert.match(researchContext(gpu, { ...check, taskStart: false }), /Nvidia/);
  const next = user('Stimmt das so?', { taskStart: true });
  const conversation = JSON.parse(JSON.stringify([...gpu, next, { role: 'assistant', content: 'Welche Aussage?' }]));
  assertIsolated(conversation, followUp);
  assert.equal(taskHistory(conversation).length, 2);
  assert.equal(documentHistory(conversation).current, '');
  assert.equal(correctionInput(user('Korrigiere den Text.'), conversation), null);
  assert.match(documentHistory(conversation.slice(0, 3)).current, /Nvidia/);
});
