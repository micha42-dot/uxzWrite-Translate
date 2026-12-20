import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationTasks, referencedTasks, startsTask, taskHistory, taskTitle } from '../src/lib/taskContext.ts';
import { followUpSources, modelHistory, parseSearchPlan, researchContext } from '../src/lib/chatContext.ts';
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

const mixed = [
  ...gpu.map((message, index) => ({...message, id: 'chip' + index})),
  {...check, id: 'car', taskStart: true},
  { role: 'assistant', id: 'reply', content: '## Korrigierte Fassung\n' + cars,
    sources: [{ title: 'Rathaus', url: 'https://example.org/cars', snippet: 'E-Autos' }] },
];

test('returning to an article restores its draft, sources and decisions without intervening topics', () => {
  const resume = user('Zurück zum Artikel über Nvidia: Korrigiere den ganzen Text.', { id: 'back' });
  assert.equal(correctionInput(resume, mixed).text, 'Nvidia produziert Grafikchips.');
  const stored = JSON.parse(JSON.stringify([...mixed, { ...resume, resumeTaskId: 'chip0', taskStart: false },
    { role: 'assistant', id: 'style', content: 'Welche Formulierung?' }]));
  for (const context of [researchContext(stored, followUp), JSON.stringify(modelHistory(stored, followUp, ''))]) {
    assert.match(context, /Nvidia/);
    assert.match(context, /US-Zahlen/);
    assert.doesNotMatch(context, /E-Autos|Rathaus|München/);
  }
  assert.equal(followUpSources(stored, followUp)[0].title, 'Chipbericht');
  assert.equal(followUpSources(stored, followUp)[0].reused, true);
  assert.equal(stored[1].sources[0].reused, undefined);
  assert.equal(correctionInput(user('Korrigiere den Originaltext.', {resumeTaskId:'car'}), stored).text, cars);
  assert.deepEqual(taskHistory(stored, user('Weiter', {resumeTaskId:'missing'})), []);
  assert.equal(stored.length, 7);
});

test('alternating tasks remain disjoint, including subsequent implicit follow-ups and branches', () => {
  const turns = [...mixed];
  for (let i = 0; i < 10; i++) {
    const root = i % 2 ? 'car' : 'chip0';
    turns.push(user('Weiter.', { id: 'turn' + i, resumeTaskId: root, taskStart: false }),
      { role: 'assistant', id: 'a' + i, content: 'Detail zu ' + root });
  }
  const { groups, active } = conversationTasks(turns);
  assert.equal(groups.size, 2);
  assert.equal(taskTitle(active), cars);
  assert.equal(active.length, 12);
  assert.equal(taskHistory(turns.slice(0, -2))[0].id, 'chip0');
  assertIsolated(turns, followUp);
  assert.equal(followUpSources(turns, followUp)[0].title, 'Rathaus');
  assert.equal(followUpSources(turns, { ...followUp, taskStart: true }), undefined);
});

test('ambiguous and missing references never guess. The explicit choice wins', () => {
  const history = [...mixed, user('Faktencheck: Nvidia plant neue Server.', {id: 'server', taskStart:true})];
  const { groups } = conversationTasks(history);
  assert.deepEqual(referencedTasks(groups, 'Zurück zu Nvidia'), ['chip0','server']);
  assert.deepEqual(referencedTasks(groups, 'Zurück zu Nvidia, stimmt das so?'), ['chip0','server']);
  assert.equal(referencedTasks(groups, 'Zurück zur vorherigen Fassung'), null);
  assert.deepEqual(referencedTasks(groups, 'Back to Nvidia Server: Is that true?'), ['server']);
  assert.deepEqual(referencedTasks(groups, 'Zurück zu E-Autos'), ['car']);
  assert.deepEqual(referencedTasks(groups, 'Zurück zu Adidas'), []);
  assert.deepEqual(taskHistory(history, user('Zurück zu Nvidia')), []);
  assert.equal(taskHistory(history, user('Zurück zu Nvidia', {resumeTaskId:'chip0'}))[0].id, 'chip0');
  assert.equal(taskHistory(history, user('Zurück zu Nvidia', {taskStart:false}))[0].id, 'server');
  assert.deepEqual(taskHistory(history, user('Zurück zu Nvidia', {taskStart:true})), []);
});

test('conversational revision and confirmation prompts stay on topic and out of literal searches', () => {
  for (const q of ['Klingt noch zu sehr nach KI.', 'Das geht doch sicher noch besser!', 'Etwas sachlicher bitte.']) {
    assert.equal(startsTask(gpu, user(q)), false, q);
  }
  for (const q of ['Kannst du das bitte nochmal überprüfen?', 'Passt das jetzt so?', 'Kann ich das so veröffentlichen?',
    'Zurück zu Nvidia: Stimmt das so?', 'Could you check that again?']) {
    assert.deepEqual(parseSearchPlan([q]), [], q);
  }
  assert.deepEqual(parseSearchPlan(['Nvidia Umsatz 2025']), ['Nvidia Umsatz 2025']);
});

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
