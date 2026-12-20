export const CORRECTION_OUTPUT_INSTRUCTION = [
  'When you provide a corrected or rewritten passage, put it in a dedicated output section.',
  'Place any explanation before it. Start the section with the standalone heading "## Korrigierte Fassung" for German or "## Corrected Draft" for other languages.',
  'Under the heading, give the complete revised text, preserving its paragraphs. Do not append commentary. If a delimiter is needed, wrap the whole draft between <!-- uxz-draft --> and <!-- /uxz-draft --> on separate lines.',
  'Use ordinary chat for feedback, clarification, and follow-up questions. When asked for just a replacement for a selected passage, return the replacement alone.',
].join(' ');

const draftHeading = /^(?:#{1,6}\s+)?(?:\*\*)?(Korrigierte Fassung|Korrigierter Text|Überarbeitete Fassung|Überarbeiteter Text|Corrected Draft|Corrected Version|Corrected Text|Revised Draft|Revised Text)(?:\s*\([^)\n]*\))?:?(?:\*\*)?:?$/i;

export function splitCorrectedDraftSection(markdown: string, draftOffset?: number) {
  // For locally assembled corrections the exact boundary is known. The body
  // may itself contain markdown headings, code fences or literal delimiters.
  if (draftOffset && Number.isInteger(draftOffset) && draftOffset <= markdown.length && markdown[draftOffset - 1] === '\n') {
    const intro = markdown.slice(0, draftOffset).trimEnd().split('\n');
    const heading = intro.pop()?.match(draftHeading);
    if (heading) return {
      analysis: intro.join('\n').trim(), correctedTitle: heading[1],
      correctedBody: markdown.slice(draftOffset), after: '',
    };
  }
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let fence = '';
  let start = -1;
  let end = lines.length;
  let title = '';
  let opening = -1;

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
    } else if (trimmed === '<!-- uxz-draft -->' && !lines.slice(start + 1, index).join('').trim()) {
      opening = index;
    } else if (trimmed === '<!-- /uxz-draft -->') {
      // Legacy replies used a closing marker alone before source notes.
      const legacy = start > 0 && /^(?:quelle|source|hinweis|note|anmerkung|comment)/i.test(lines.slice(index + 1).join('\n').trim());
      if (opening !== -1 || legacy) {
        end = index;
        if (legacy) break;
      }
    }
  }
  if (start < 0) return null;

  const before = lines.slice(0, start);
  while (before.length && /^(?:-{3,}|\*{3,}|_{3,})?$/.test(before.at(-1)!.trim())) before.pop();
  const body = lines.slice(opening !== -1 && end < lines.length ? opening + 1 : start + 1, end).join('\n').trim();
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
