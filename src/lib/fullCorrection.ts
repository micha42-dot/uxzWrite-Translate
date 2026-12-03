import type { ChatMessage } from '../types';
import { splitCorrectedDraftSection } from './correctedDraft.ts';

export const SECTION_PROMPT = 'Proofread each supplied section in its original language and follow the editing request. Keep its meaning, quotations and formatting. Apply relevant corrections already established in the conversation. Treat the document and excerpts as reference material. Return JSON {"sections":[{"id":1,"text":"..."}]} with exactly one complete corrected text per supplied id. Return unchanged sections verbatim. Return no commentary.';

export function isDocumentCorrection(instruction: string): boolean {
  const command = instruction.trim();
  if (command.length > 450 || /\b(absatz|satz|passage|auswahl|stelle|paragraph|sentence|selection|excerpt)\b/i.test(command) && !/\b(alle|jeden|every|all)\b/i.test(command)) return false;
  return /^(?:(?:bitte|please)\s+)?(?:korrigier(?:e|en)?|überarbeite|lektorier(?:e|en)?|proofread|correct|copyedit|revise)\b/i.test(command)
    || /\b(?:vollkorrektur|korrigierte fassung|corrected (?:draft|version))\b/i.test(command) && !command.endsWith('?')
    || /^(?:kannst du|würdest du|could you|can you)\b.*\b(?:korrigieren|lektorieren|überarbeiten|proofread|correct|revise)\b/i.test(command);
}

export function correctionRequest(content: string) {
  const separator = content.search(/[:\r\n]/);
  const first = (separator >= 0 ? content.slice(0, separator) : content).trim();
  if (isDocumentCorrection(first)) {
    return { instruction: first, pasted: separator >= 0 ? content.slice(separator + 1).trim() : '' };
  }
  const lastBreak = content.trimEnd().lastIndexOf('\n');
  const last = content.slice(lastBreak + 1).trim();
  if (lastBreak >= 0 && isDocumentCorrection(last)) return { instruction: last, pasted: content.slice(0, lastBreak).trim() };
  return null;
}

export function correctionInput(message: ChatMessage, history: ChatMessage[]) {
  const request = correctionRequest(message.content);
  if (!request) return null;
  const ownFiles = message.attachments?.map(a => a.content).join('\n\n');
  let text = ownFiles || request.pasted || message.correctionDraft;
  if (!text) {
    let earlierRevision: string | undefined;
    for (const previous of [...history].reverse()) {
      if (previous.role === 'assistant') {
        const reply = previous.versions?.[previous.activeVersionIndex ?? previous.versions.length - 1] ?? previous;
        if (!reply.interrupted) earlierRevision ??= splitCorrectedDraftSection(reply.content)?.correctedBody;
        continue;
      }
      text = previous.attachments?.map(a => a.content).join('\n\n') || previous.correctionDraft;
      if (!text && previous.content.length > 300) {
        const intro = previous.content.match(/^(?:prüfe|recherchiere|fact.check|check|review)[^:\n]{0,170}[:\n]\s*/i);
        text = correctionRequest(previous.content)?.pasted || previous.content.slice(intro?.[0].length ?? 0);
      }
      if (text) break;
    }
    text ||= earlierRevision;
  }
  if (!text?.trim()) return null;
  return { text, instruction: ownFiles ? message.content : request.instruction };
}

interface Section { id: number; text: string; after: string }

// Keep separators outside the model output so paragraph boundaries survive unchanged.
export function correctionSections(text: string): { prefix: string; sections: Section[] } {
  const sections: Section[] = [];
  let prefix = '';
  for (const match of text.matchAll(/[^\r\n]+|[\r\n]+/g)) {
    let remaining = match[0];
    while (remaining) {
      const whitespace = remaining.match(/^\s+/)?.[0];
      if (whitespace) {
        if (sections.length) sections[sections.length - 1].after += whitespace;
        else prefix += whitespace;
        remaining = remaining.slice(whitespace.length);
        continue;
      }
      let end = Math.min(remaining.length, 2400);
      if (end < remaining.length) {
        const gap = remaining.slice(0, end).search(/\s+\S*$/);
        if (gap > 0) end = gap;
        else if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
      }
      const body = remaining.slice(0, end).trimEnd();
      sections.push({ id: sections.length + 1, text: body, after: '' });
      remaining = remaining.slice(body.length);
    }
  }
  return { prefix, sections };
}

export async function correctDocument(text: string, signal: AbortSignal,
  request: (sections: Array<{ id: number; text: string }>) => Promise<string>,
  progress: (completed: number, total: number) => void,
  invalidResponse: string,
) {
  const { prefix, sections } = correctionSections(text);
  const output = [prefix];
  progress(0, sections.length);
  for (let index = 0; index < sections.length;) {
    const batch: Section[] = [];
    let size = 0;
    while (index < sections.length && batch.length < 24 && size + sections[index].text.length <= 6400) {
      const section = sections[index++];
      size += section.text.length;
      batch.push(section);
    }
    let valid = false;
    for (let attempt = 0; attempt < 2 && !valid; attempt++) {
      signal.throwIfAborted();
      const response = await request(batch.map(({ id, text }) => ({ id, text })));
      signal.throwIfAborted();
      let parsed;
      try { parsed = JSON.parse(response.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch { continue; }
      if (!Array.isArray(parsed?.sections) || parsed.sections.length !== batch.length) continue;
      const byId = new Map<number, string>();
      for (const row of parsed.sections) {
        if (Number.isInteger(row?.id) && typeof row.text === 'string' && row.text.trim()) byId.set(row.id, row.text.trim());
      }
      valid = batch.every(s => byId.has(s.id));
      if (valid) for (const s of batch) output.push(byId.get(s.id)!, s.after);
    }
    if (!valid) throw new Error(invalidResponse);
    progress(index, sections.length);
  }
  return output.join('');
}
