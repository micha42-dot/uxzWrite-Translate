import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFacts } from '../src/lib/factCheck.ts';
import { researchJournal } from '../src/lib/research.ts';
import { startsTask } from '../src/lib/taskContext.ts';
import { correctionInput, correctDocument } from '../src/lib/fullCorrection.ts';
import { parseSearchPlan } from '../src/lib/chatContext.ts';
import { splitIntoParagraphChunks } from '../src/lib/diff.ts';
import { splitCorrectedDraftSection } from '../src/lib/correctedDraft.ts';
import { streamCompletion } from '../supabase/functions/_shared/streamCompletion.ts';

const user = content => ({ role: 'user', content });
const old = [
  user('Faktencheck: Nvidia entwickelt Grafikchips. Der Konzern hat in München ein Büro.'),
  {role: 'assistant', content: 'Belegt [1].\n## Korrigierte Fassung\nNvidia entwickelt Grafikchips. Der Konzern hat in München ein Büro.',
   sources: [{url:'https://test.invalid/nv',title:'Bilanz',snippet:'Nvidia'}]}
];
test('Ein gemeinsamer Ort darf keinen alten Artikel zur Korrektur auswählen', () => {
  const request = user('Prüfe den Artikel über E-Autos in München auf Fakten.');
  assert.equal(correctionInput(request, old)?.text?.includes('Nvidia') ?? false, false);
});
for (const [phrase, expected] of [
  ['Wie viele E-Autos gibt es in München?', true],
  ['Und wie viele E-Autos gibt es in München?', true],
  ['Was macht Nvidia?', false],
  ['Kannst du noch eine Überschrift vorschlagen?', false],
  ['Faktencheck: Wie viele Elektroautos fahren in Berlin?', true],
  ['Kannst du das genauer erklären?', false],
  ['Mach es etwas lebendiger.', false],
  ['Kannst du noch eine knackigere Headline vorschlagen?', false],
  ['Stimmt das so?', false],
  ['Nächste Aufgabe: Erkläre mir die Photovoltaik.', true],
]) {
  test((expected ? 'Neue Aufgabe · ' : 'Fortsetzen · ') + phrase, () => {
    assert.equal(startsTask(old, user(phrase)), expected);
  });
}
for (const phrase of ['Stimmt das so?', 'Stimmt das jetzt alles so?', 'Stimmt das so…?', 'Bist Du Dir da sicher?']) {
  test('Keine wörtliche Suche · ' + phrase, () => {
    assert.deepEqual(parseSearchPlan([phrase]), []);
  });
}

const original = 'Der Umsatz lag bei 30 Millionen Euro.';
const changed = 'Der Umsatz lag bei 42 Millionen Euro.';
const article = name => 'Geschäftszahlen\n' + name + '\n' + original;
function fixture(company, journal = researchJournal('local-test')) {
  const queries = [];
  const options = {
    journal, mode:'deep', english:false, signal:new AbortController().signal, update:()=>{},
    search:async query => {
      queries.push(query);
      const name = query.split(' ')[0];
      return [{url:'https://test.invalid/' + name, title:name, snippet:name === 'BMW' ? original : changed}];
    },
    request:async (_, data) => {
      if (data.sections) {
        let subject = company;
        return JSON.stringify({sections:data.sections.map(s => {
          if (['BMW','Nvidia'].includes(s.text)) subject = s.text;
          const claims = s.text.includes(original) ? [{text:original,query:subject+' Umsatz'}] : [];
          return {id:s.id,claims};
        })});
      }
      if (data.statement) return JSON.stringify({supported:true,entity:true,time:true,measure:true,meaning:true});
      const name = data.sources[0].title;
      return JSON.stringify(name === 'BMW'
        ? {status:'supported',reason:name,evidence:[{id:1,quote:original}]}
        : {status:'correction',from:'30',to:'42',reason:name,evidence:[{id:1,quote:changed}]});
    },
  };
  return {queries,options};
}

test('Zwei Firmen im selben Artikel mit identischem Umsatzsatz', async () => {
  const {options, queries} = fixture('Nvidia');
  const result = await checkFacts(article('Nvidia')+'\nBMW\n'+original, options);
  assert.ok(result.text.endsWith('BMW\n'+original), JSON.stringify({queries,output:result.text}));
});
test('Firmenwechsel nach gespeicherter Tiefenprüfung', async () => {
  const first = fixture('Nvidia');
  const before = await checkFacts(article('Nvidia'), first.options);
  assert.equal(before.text, 'Geschäftszahlen\nNvidia\n'+changed);
  const next = fixture('BMW',researchJournal('local-test',first.options.journal.snapshot()));
  const after = await checkFacts(article('BMW'), next.options);
  assert.equal(after.text, article('BMW'), JSON.stringify({queries:next.queries,output:after.text}));
});
test('Kontrollfall · BMW allein im frischen Dokument', async () => {
  const {options, queries} = fixture('BMW');
  const result = await checkFacts(article('BMW'), options);
  assert.deepEqual(queries,['BMW Umsatz']);
  assert.equal(result.text, article('BMW'));
});
test('Wörtliches Zitat über Abschnittsgrenzen', async () => {
  const quoted = '„'+'Wort '.repeat(485)+original+'“';
  const result = await checkFacts(quoted, fixture('Nvidia').options);
  assert.equal(result.text.slice(-40), quoted.slice(-40));
});
test('Langer Einzelabsatz bleibt unter dem Limit je Anfrage', () => {
  const pieces = splitIntoParagraphChunks('X'.repeat(41000), 2400);
  assert.ok(pieces.every(s => s.text.length <= 2400), JSON.stringify(pieces.map(s => s.text.length)));
  assert.equal(pieces.map(s=>s.text).join(''), 'X'.repeat(41000));
});

test('Quellenkonflikt bleibt sichtbar, selbst wenn das Modell nur die Änderung belegt', async () => {
  const { options } = fixture('Nvidia');
  const result = await checkFacts(original, {
    ...options, mode: 'quick',
    search: async () => [changed, original].map((snippet, i) => ({
      url: 'https://test.invalid/' + i, title: 'Bilanz', snippet,
    })),
  });
  assert.equal(result.text, original);
  assert.match(result.notes, /Widersprüchliche Quellen/);
  assert.equal(result.sources.length, 2);
});

test('Direkte Rede über Absätze bleibt auch beim Korrekturlesen erhalten', async () => {
  const text = 'Er sagte „Das ist\nmein Wort.“';
  const after = await correctDocument(text, new AbortController().signal,
    async sections => JSON.stringify({sections: sections.map(s => ({id:s.id, text:s.text.replace('Wort', 'Buch')}))}),
    () => {}, 'missing', () => {});
  assert.equal(after, text);
});

test('Hinweis nach einem Doppelpunkt ist kein Artikel', () => {
  const request = user('Korrigiere den Text. Achtung: Namen ungekürzt lassen.');
  assert.match(correctionInput(request, old).text, /Nvidia/);
});

test('Redaktionelle Marker können wörtlich im Text vorkommen', () => {
  const heading = '## Korrigierte Fassung\n';
  const text = 'Anfang\n<!-- /uxz-draft -->\nDer Schluss.';
  assert.equal(splitCorrectedDraftSection(heading + text).correctedBody, text);
  const intro = 'Notizen.\n' + heading;
  assert.equal(splitCorrectedDraftSection(intro + text, intro.length).correctedBody, text);
  const tagged = heading + '<!-- uxz-draft -->\n' + text + '\n<!-- /uxz-draft -->\nNachwort';
  assert.equal(splitCorrectedDraftSection(tagged).correctedBody, text);
});

test('Transportende allein, Längenlimit und kaputte Ereignisse bleiben unvollständig', () => {
  for (const [frames, expected] of [
    [['{"delta":"Teil"}'], false],
    [['{"delta":"Teil"}', '{"done":true}'], true],
    [['{"type":"message_stop"}'], true],
    [['[DONE]'], true],
    [['{"choices":[{"finish_reason":"length"}]}','[DONE]'], false],
    [['{"delta":{"stop_reason":"max_tokens"}}','{"type":"message_stop"}'], false],
    [['{"delta":', '[DONE]'], false],
  ]) {
    const stream = streamCompletion();
    frames.forEach(frame => stream.observe(frame));
    assert.equal(stream.complete(), expected, JSON.stringify(frames));
  }
});

test('Umbruch erhält Trennzeichen und Unicode auch im langen Einzelabsatz', () => {
  const input = 'Guten Tag!  ' + '⛵🌊'.repeat(240) + '\r\n\r\n' + 'Sehr lang. '.repeat(400);
  const parts = splitIntoParagraphChunks(input, 83);
  assert.ok(parts.every(s => s.text.length <= 83 && s.text.isWellFormed()));
  assert.equal(parts.map(s => s.text + s.separatorAfter).join(''), input);
});

test('Auch eine doppelte Suchanfrage darf den Nvidia-Beleg nicht BMW zuordnen', async () => {
  const { options } = fixture('Nvidia');
  const source = article('Nvidia') + '\nBMW\n' + original;
  const result = await checkFacts(source, {
    ...options,
    request: async (prompt, data) => (await options.request(prompt, data)).replaceAll('BMW Umsatz', 'Nvidia Umsatz'),
  });
  assert.equal(result.text, 'Geschäftszahlen\nNvidia\n' + changed + '\nBMW\n' + original);
  assert.match(result.notes, /Zuordnung unklar/);
});
