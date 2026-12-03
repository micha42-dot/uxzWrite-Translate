import assert from 'node:assert/strict';
import test from 'node:test';
import { splitCorrectedDraftSection } from '../src/lib/correctedDraft.ts';

test('isolates the editor text from the fact check and subsequent comments', () => {
  const reply = 'Datum geprüft [1].\r\n\r\n---\r\n## Korrigierte Fassung\r\nAbsatz eins.\r\n\r\nAbsatz zwei.\r\n<!-- /uxz-draft -->\r\nQuelle zum Datum.';
  assert.deepEqual(splitCorrectedDraftSection(reply), {
    analysis: 'Datum geprüft [1].',
    correctedTitle: 'Korrigierte Fassung',
    correctedBody: 'Absatz eins.\n\nAbsatz zwei.',
    after: 'Quelle zum Datum.',
  });
});

test('opens saved replies with a legacy heading and wrapped draft', () => {
  assert.equal(splitCorrectedDraftSection('**Corrected Draft:**\n```text\nClean copy.\n```').correctedBody, 'Clean copy.');
});

test('a heading shown as code or mentioned in conversation does not create an editor field', () => {
  assert.equal(splitCorrectedDraftSection('~~~md\n## Corrected Draft\n~~~'), null);
  assert.equal(splitCorrectedDraftSection('Was steht unter „Korrigierte Fassung“?'), null);
});

test('preserves multiple code blocks within a technical draft', () => {
  const body = '```text\nfirst\n```\n\nAnother example:\n\n```text\nsecond\n```';
  assert.equal(splitCorrectedDraftSection('## Corrected Draft\n' + body).correctedBody, body);
});
