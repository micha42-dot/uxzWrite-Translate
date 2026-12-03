export const CORRECTION_OUTPUT_INSTRUCTION = [
  'When you provide a corrected or rewritten passage, put it in a dedicated output section.',
  'Place any explanation before it. Start the section with the standalone heading "## Korrigierte Fassung" for German or "## Corrected Draft" for other languages.',
  'Under the heading, give the complete revised text, preserving its paragraphs. If commentary follows, put <!-- /uxz-draft --> on its own line before that commentary.',
  'Use ordinary chat for feedback, clarification, and follow-up questions. When asked for just a replacement for a selected passage, return the replacement alone.',
].join(' ');

const draftHeading = /^(?:#{1,6}\s+)?(?:\*\*)?(Korrigierte Fassung|Korrigierter Text|Überarbeitete Fassung|Überarbeiteter Text|Corrected Draft|Corrected Version|Corrected Text|Revised Draft|Revised Text)(?:\s*\([^)\n]*\))?:?(?:\*\*)?:?$/i;

export function splitCorrectedDraftSection(markdown: string) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let fence = '';
  let start = -1;
  let end = lines.length;
  let title = '';

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const delimiter = trimmed.match(/^(?:`{3,}|~{3,})/)?.[0];
    if (fence) {
      if (delimiter && trimmed === delimiter && delimiter.startsWith(fence)) fence = '';
      continue;
    }
    if (delimiter) {
      fence = delimiter;
      continue;
    }
    if (start < 0) {
      const match = trimmed.match(draftHeading);
      if (match) {
        start = index;
        title = match[1];
      }
    } else if (trimmed === '<!-- /uxz-draft -->') {
      end = index;
      break;
    }
  }
  if (start < 0) return null;

  const before = lines.slice(0, start);
  while (before.length && /^(?:-{3,}|\*{3,}|_{3,})?$/.test(before.at(-1)!.trim())) before.pop();
  const body = lines.slice(start + 1, end).join('\n').trim();
  const bodyLines = body.split('\n');
  const wrapper = bodyLines[0].match(/^(`{3,}|~{3,})(?:markdown|md|txt|text)?[ \t]*$/i);
  const close = wrapper ? bodyLines.findIndex((line, i) => {
    const trimmed = line.trim();
    return i > 0 && trimmed.startsWith(wrapper[1]) && /^[`]+$|^~+$/.test(trimmed);
  }) : -1;
  return {
    analysis: before.join('\n').trim(),
    correctedTitle: title,
    correctedBody: close > 0 && close === bodyLines.length - 1 ? bodyLines.slice(1, close).join('\n') : body,
    after: lines.slice(end + 1).join('\n').trim(),
  };
}
