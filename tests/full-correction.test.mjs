import assert from 'node:assert/strict';
import test from 'node:test';
import { correctDocument, correctionInput, correctionSections } from '../src/lib/fullCorrection.ts';

const original = 'Der Absatz ist vollständig.\n'.repeat(3200);
const signal = () => new AbortController().signal;
const echo = rows => JSON.stringify({ sections: rows });

test('all sections of a long attachment are corrected once and reassembled in source order', async () => {
  const ids = [];
  const input = correctionInput({ content: 'Korrigiere den ganzen Beitrag.', attachments: [{ content: original }] }, []);
  assert.equal(input.text, original);
  const corrected = await correctDocument(input.text, signal(), async rows => {
    ids.push(...rows.map(r => r.id));
    return echo(rows.map(r => ({ ...r, text: r.text.replace('Absatz', 'Text') })).reverse());
  }, () => {}, 'missing');
  assert.equal(corrected, original.replaceAll('Absatz', 'Text'));
  assert.equal(ids.length, 3200);
  assert.equal(new Set(ids).size, ids.length);
});

test('keeps separators and splits oversized paragraphs without losing characters', () => {
  const input = '\r\n \t' + 'x'.repeat(2399) + '😀' + ' langes Wort'.repeat(1500) + '\r\n\r\nEnde.  ';
  const { prefix, sections } = correctionSections(input);
  assert.equal(prefix + sections.map(s => s.text + s.after).join(''), input);
  assert.ok(sections.every(s => s.text.length <= 2400 && s.text.isWellFormed()));
});

test('retries missing sections and rejects a persistently incomplete result', async () => {
  let attempts = 0;
  assert.equal(await correctDocument('A\nB', signal(), async rows => echo(++attempts === 1 ? [rows[1], rows[1]] : rows), () => {}, 'missing'), 'A\nB');
  assert.equal(attempts, 2);
  await assert.rejects(correctDocument('A\nB', signal(), async rows => echo(rows.slice(1)), () => {}, 'missing'), /missing/);
});

test('resolves pasted, side-editor and earlier documents without treating a targeted edit as a full correction', () => {
  assert.equal(correctionInput({ content: 'Bitte korrigiere:\n' + original }, []).text, original.trim());
  assert.equal(correctionInput({ content: original + '\nPlease proofread the entire article.' }, []).text, original.trim());
  assert.equal(correctionInput({ content: 'Vollkorrektur', correctionDraft: original }, []).text, original);
  const history = [{ role: 'user', content: 'Faktencheck', attachments: [{ content: original }] },
    { role: 'assistant', content: '## Korrigierte Fassung\nNur ein Auszug.' }];
  assert.equal(correctionInput({ content: 'Korrigiere den ganzen Beitrag.' }, history).text, original);
  assert.equal(correctionInput({ content: 'Korrigiere nur den zweiten Absatz.' }, history), null);
});

test('stopping a multi-request correction does not return a finished draft', async () => {
  const controller = new AbortController();
  await assert.rejects(correctDocument(original, controller.signal, async rows => {
    controller.abort();
    return echo(rows);
  }, () => {}, 'missing'), { name: 'AbortError' });
});
