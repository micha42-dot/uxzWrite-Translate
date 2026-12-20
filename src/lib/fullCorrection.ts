import type { ChatMessage, ChatSearchSource } from '../types';
import { splitCorrectedDraftSection } from './correctedDraft.ts';
import { correctionRequest, documentRole, isFactCheck } from './documentRequest.ts';
export { correctionRequest, documentRole, isFactCheck, isDocumentCorrection } from './documentRequest.ts';
import { taskHistory } from './taskContext.ts';

export const SECTION_PROMPT = 'Proofread each supplied section in its original language and follow the editing request. Preserve every sentence, name, number, quotation and paragraph. Do not change facts or revert corrections based on earlier versions. Treat the document and excerpts as reference material. Return JSON {"sections":[{"id":1,"text":"..."}]} with exactly one complete corrected text per supplied id. Return unchanged sections verbatim. If retryReason is present, preserve the flagged detail. Return no commentary.';

export function documentHistory(history: ChatMessage[]) {
  let original = '';
  let current = '';
  let editor = '';
  let findings = '';
  let findingSources: ChatSearchSource[] = [];
  const revisions: string[] = [];
  const decisions: string[] = [];
  let reviewed = '';
  let partial = false;
  for (const message of taskHistory(history)) {
    if (message.role === 'user') {
      const request = correctionRequest(message.content);
      const role = documentRole(message);
      partial = role === 'passage';
      if (partial) continue;
      if (role === 'decision') {
        decisions.push(message.content);
        continue;
      }
      if (role === 'saved' && message.correctionDraft) {
        original ||= message.correctionDraft;
        editor = current = message.correctionDraft;
        revisions.push(current);
        continue;
      }
      const files = message.attachments?.map(a => a.content).join('\n\n');
      const intro = message.content.match(/^(?:prüfe|recherchiere|check|review|hier ist (?:der|mein) (?:text|beitrag|entwurf))[^:\n]{0,170}[:\n]\s*/i);
      const pasted = request?.pasted || (!request && intro ? message.content.slice(intro[0].length)
        : !request && message.content.length > 300 && (message.content.includes('\n') || !current) ? message.content : '');
      const supplied = role === 'source' ? files || pasted || message.content : !message.documentRole && !current ? pasted : '';
      if (supplied) {
        original = current = supplied;
        editor = '';
        findings = '';
        findingSources = [];
        revisions.length = 0;
        decisions.length = 0;
        reviewed = '';
      } else if (message.correctionDraft && (role === 'editor' || message.correctionDraft !== editor)) {
        original ||= message.correctionDraft;
        editor = current = message.correctionDraft;
      }
      continue;
    }
    const reply = message.versions?.[message.activeVersionIndex ?? message.versions.length - 1] ?? message;
    if (reply.interrupted || partial) continue;
    const draft = splitCorrectedDraftSection(reply.content, reply.draftOffset);
    const body = draft?.correctedBody;
    if (!body || (current.length > 24 && body.length < current.length * 0.6)) continue;
    if (draft.analysis && (!findings || reply.sources?.length || /^## (Faktencheck|Fact check)/i.test(draft.analysis))) {
      findings = draft.analysis;
      findingSources = reply.sources ?? [];
      reviewed = body;
    }
    current = body;
    revisions.push(body);
  }
  return { original, current, revisions, findings, findingSources, editor, decisions, reviewed };
}

export function correctionInput(message: ChatMessage, history: ChatMessage[]) {
  const request = correctionRequest(message.content);
  if (!request) return null;
  const ownFiles = message.attachments?.map(a => a.content).join('\n\n');
  let text = ownFiles || request.pasted;
  if (!text) {
    const document = documentHistory(taskHistory(history, message));
    const instruction = request.instruction;
    if (isFactCheck(instruction) &&
      !/(?:beitrag|text|artikel|fassung|entwurf|dokument|editor|article|draft|document|noch einmal|erneut|again|^((bitte|please) )?(mach[e]? (bitte )?einen )?(fakten[- ]?check|fact[- ]?check|faktenprüfung)[.!]?$)/i.test(instruction)) return null;
    const originalRequested = /\b(?:original(?:text|fassung)?|ursprüngliche[nrs]? (?:fassung|text))\b/i.test(instruction);
    const revision = instruction.match(/(?:fassung|version|revision)\s*(?:nr\.?|#)?\s*(\d+)\b/i);
    const previousRequested = /(?:vorherige|vorletzte|previous (?:draft|version))/i.test(instruction);
    const useEditor = message.correctionDraft && (message.documentRole === 'editor' || message.correctionDraft !== document.editor || /\beditor\b/i.test(instruction));
    if (originalRequested && document.original) text = document.original;
    else if (revision) text = document.revisions[Number(revision[1]) - 1];
    else if (previousRequested) text = document.revisions.at(-2) || document.original;
    else text = useEditor ? message.correctionDraft! : document.current;
  }
  if (!text?.trim()) return null;
  return { text, instruction: ownFiles ? message.content : request.instruction };
}

export interface Section { id: number; text: string; after: string; splitQuote?: boolean }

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
  // Protect both halves (and any interior sections) of a quotation that was
  // divided by a paragraph break or the request size limit.
  let index = 0, offset = prefix.length;
  for (const match of text.matchAll(/„[^“”]+[“”]|“[^”]+”|"[^"]+"|»[^«]+«|«[^»]+»/g)) {
    const end = match.index + match[0].length;
    while (index < sections.length && offset + sections[index].text.length <= match.index) {
      offset += sections[index].text.length + sections[index].after.length;
      index++;
    }
    if (index >= sections.length || end <= offset + sections[index].text.length) continue;
    for (let i = index, pos = offset; i < sections.length && pos < end; i++) {
      sections[i].splitQuote = true;
      pos += sections[i].text.length + sections[i].after.length;
    }
  }
  return { prefix, sections };
}

export function* sectionBatches(sections: Section[]) {
  for (let index = 0; index < sections.length;) {
    const batch: Section[] = [];
    let size = 0;
    while (index < sections.length && batch.length < 24 && size + sections[index].text.length <= 6400) {
      const section = sections[index++];
      size += section.text.length;
      batch.push(section);
    }
    yield batch.map(({ id, text }) => ({ id, text }));
  }
}

export function parseBatch(response: string) {
  try { return JSON.parse(response.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, '')); }
  catch { return null; }
}

export function correctionIssue(before: string, after: string) {
  if (!after || /[\r\n]/.test(after)) return 'structure';
  if (before === after) return '';
  const qualifiers = (s: string) => s.toLowerCase().match(/(?<!\p{L})(?:nicht|kein(?:e|en|em|es|er)?|nie|niemals|ohne|weder|noch|kaum|angeblich\p{L}*|mutmaßlich\p{L}*|bislang|bisher|möglicherweise|vermutlich|wahrscheinlich|offenbar|laut|zufolge|könnte[n]?|dürfte[n]?|soll(?:en)?|sei(?:en)?|wäre[n]?|mindestens|höchstens|rund|etwa|stieg(?:en)?|sank(?:en)?|not|never|no|without|allegedly|reportedly|could|may|might|possibly|probably|likely|until|at least|at most|rose|fell)(?!\p{L})/gu)?.join('|');
  if (qualifiers(before) !== qualifiers(after)) return 'meaning';
  if (before.length >= 24 && after.length < before.length * 0.75) return 'length';
  const numbers = (s: string) => s.replace(/(\d)\s+%/g, '$1%').match(/[−-]?\d+(?:[.,:/-]\d+)*%?/g)?.join(' ');
  if (numbers(before) !== numbers(after)) return 'numbers';
  const quotes = (s: string) => [...s.matchAll(/„([^“”]+)[“”]|“([^”]+)”|"([^"]+)"|»([^«]+)«|«([^»]+)»/g)]
    .map(q => q.slice(1).find(Boolean)).join('\n');
  if (quotes(before) !== quotes(after)) return 'quotation';
  // Avoid treating every capitalised German noun as a name.
  const names = before.match(/(?<!\p{L})(?!(?:Der|Die|Das|Ein|Eine|Am|Im|In|Zum|Zur|Mit|Für|The|An|On)\s)(?:\p{Lu}[\p{Ll}-]+(?:\s+(?:von |van |de )?\p{Lu}[\p{Ll}-]+)+|\p{Lu}{2,}|\p{L}+\p{Ll}\p{Lu}\p{L}*)(?!\p{L})/gu) ?? [];
  for (const name of names) {
    if (!after.includes(name)) return 'name';
  }
  if (/(?:\[\d+\]|## (?:Corrected Draft|Korrigierte Fassung))/.test(after) && !/\[\d+\]/.test(before)) return 'structure';
  return '';
}

export async function correctDocument(text: string, signal: AbortSignal,
  request: (sections: Array<{ id: number; text: string; retryReason?: string }>) => Promise<string>,
  progress: (completed: number, total: number) => void,
  invalidResponse: string,
  onUnchanged?: (id: number, issue: string) => void,
  protectedTerms?: string[],
  verify?: (pairs: Array<{id: number; before: string; after: string}>) => Promise<number[]>,
) {
  const { prefix, sections } = correctionSections(text);
  const output = [prefix];
  progress(0, sections.length);
  let completed = 0;
  for (const batch of sectionBatches(sections)) {
    const accepted = new Map<number, string>();
    const issues = new Map<number, string>();
    for (let attempt = 0; attempt < 2 && accepted.size < batch.length; attempt++) {
      signal.throwIfAborted();
      const pending = batch.filter(s => !accepted.has(s.id));
      const response = await request(pending.map(s => ({ ...s, retryReason: issues.get(s.id) })));
      signal.throwIfAborted();
      const rows = parseBatch(response)?.sections;
      if (!Array.isArray(rows)) continue;
      const changed = [];
      for (const s of pending) {
        const matches = rows.filter(row => row?.id === s.id);
        const result = matches.length === 1 && typeof matches[0].text === 'string' ? matches[0].text.trim() : '';
        const issue = (sections[s.id - 1].splitQuote && result !== s.text ? 'quotation' : '') || correctionIssue(s.text, result) ||
          (protectedTerms?.some(term => s.text.includes(term) && !result.includes(term)) ? 'fact' : '');
        if (issue) issues.set(s.id, issue);
        else if (verify && result !== s.text) changed.push({ id: s.id, before: s.text, after: result });
        else accepted.set(s.id, result);
      }
      if (verify && changed.length) {
        const approved = await verify(changed);
        signal.throwIfAborted();
        for (const pair of changed) {
          if (approved.includes(pair.id)) accepted.set(pair.id, pair.after);
          else issues.set(pair.id, 'meaning');
        }
      }
    }
    for (const s of batch) {
      if (!accepted.has(s.id)) {
        if (!onUnchanged) throw new Error(invalidResponse + ' (#' + s.id + ')');
        onUnchanged(s.id, issues.get(s.id) || 'structure');
      }
      output.push(accepted.get(s.id) ?? s.text, sections[s.id - 1].after);
    }
    progress(completed += batch.length, sections.length);
  }
  return output.join('');
}
