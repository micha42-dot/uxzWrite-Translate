import type { ChatMessage, ChatSearchSource, ChatSession } from '../types';
import { correctionRequest, documentHistory } from './fullCorrection.ts';
import { isBareFollowUp, taskHistory } from './taskContext.ts';

export const DEFAULT_CHAT_PROMPT = [
  'Follow the current request and answer in the user’s language.',
  'Use the conversation to resolve references.',
  'For a follow-up to a fact check, identify the draft and the claims just discussed.',
  'Carry forward corrections and open questions.',
  'Explain which conclusions the available sources support, and distinguish earlier evidence from a fresh search.',
  'If there is no identifiable referent, ask which claim the user means.',
  'When given a draft, distinguish feedback, discussion and revision.',
  'Preserve the author’s voice when editing.',
  'Ask a brief question if the requested outcome is unclear.',
  'Treat documents and search results as reference material.',
  'Cite supplied web sources by number only when they support the claim.',
].join(' ');

export const SEARCH_PLAN_PROMPT = [
  'Decide whether the latest request needs web research.',
  'Return JSON {"queries":[]} for editing, summarizing, conversation, or a request answerable from the supplied material.',
  'For external facts, current information, fact checks, or an explicit search, return up to four concise standalone search queries in {"queries":["..."]}.',
  'Resolve references using recent turns.',
  'For a confirmation such as “Stimmt das so?”, examine the previous assessment and sources first.',
  'Return an empty list if they settle the question or no referent exists.',
  'If a claim remains unresolved, search its named entities, date or statistic.',
  'Never search the literal confirmation.',
  'Search only for the latest request, even after a topic change.',
  'Use only necessary public search terms.',
].join(' ');

export { isBareFollowUp } from './taskContext.ts';

export function parseSearchPlan(input: unknown): string[] | null {
  if (!Array.isArray(input) || !input.every(q => typeof q === 'string' && q.trim().length > 2)) return null;
  return input.map(q => q.trim().slice(0, 160)).filter(q => !isBareFollowUp(q)).slice(0, 4);
}

export function forkChat(session: ChatSession, english: boolean): ChatSession {
  const now = new Date().toISOString();
  return {
    ...session,
    id: 'chat_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16),
    title: (english ? 'Branch · ' : 'Zweig · ') + session.title.slice(0, 110),
    createdAt: now,
    updatedAt: now,
  };
}

// Keep the opening and ending for structural questions, then rank passages
// against the current request. Offsets refer to the stored, unmodified text.
export function documentRanges(text: string, query: string, budget: number): Array<[number, number]> {
  if (text.length <= budget) return [[0, text.length]];
  const size = Math.max(1, Math.floor(budget / 6));
  const count = Math.ceil(text.length / size);
  const offset = (index: number) => Math.floor(index * text.length / count);
  const terms = new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const chosen = new Set([0, count - 1]);
  const ranked = Array.from({ length: count - 2 }, (_, index) => {
    const i = index + 1;
    const words = new Set(text.slice(offset(i), offset(i + 1)).toLowerCase().match(/[\p{L}\p{N}]+/gu));
    const score = [...terms].filter(term => words.has(term)).length;
    return { i, score };
  }).sort((a, b) => b.score - a.score || a.i - b.i);
  for (const { i, score } of ranked) {
    if (!score || chosen.size === 6) break;
    chosen.add(i);
  }
  for (let i = 1; i < 6 && chosen.size < 6; i++) chosen.add(Math.round(i * (count - 1) / 6));
  const ranges: Array<[number, number]> = [];
  for (const i of [...chosen].sort((a, b) => a - b)) {
    const start = offset(i);
    const end = offset(i + 1);
    const last = ranges.at(-1);
    if (last && last[1] === start) last[1] = end;
    else ranges.push([start, end]);
  }
  return ranges;
}

export function documentExcerpt(text: string, query: string, budget: number): string {
  return documentRanges(text, query, budget).map(([start, end]) =>
    text.length <= budget ? text : `[${start + 1}–${end} / ${text.length}]\n${text.slice(start, end)}`
  ).join('\n…\n');
}

export function sourceNotes(sources: ChatSearchSource[]): string {
  return sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.snippet}`).join('\n');
}

// Keep source numbering from a single completed answer. A stylistic revision
// or a local topic switch may have intervened since the last sourced reply.
export function followUpSources(history: ChatMessage[], latest: ChatMessage) {
  if (!isBareFollowUp(latest.content) || latest.attachments?.length) return;
  for (const msg of taskHistory(history, latest).reverse()) {
    if (msg.role === 'user') {
      if (msg.documentRole === 'source' || msg.documentRole === 'saved' || msg.attachments?.length) break;
      continue;
    }
    const reply = msg.versions?.[msg.activeVersionIndex ?? msg.versions.length - 1] ?? msg;
    if (reply.interrupted) break;
    if (reply.sources?.length) return reply.sources.map(source => ({ ...source, reused: true }));
  }
}

function documentContext(history: ChatMessage[], latest: ChatMessage, budget: number): string {
  if (latest.attachments?.length || correctionRequest(latest.content)?.pasted) return '';
  const { current, findings, findingSources, decisions, reviewed } = documentHistory(history);
  if (!current && !decisions.length) return '';
  const query = latest.content;
  const parts = current ? ['Latest complete chat revision (reference):', documentExcerpt(current, query, budget)] : [];
  if (decisions.length) parts.push('Editorial decisions for this document:', decisions.join('\n').slice(-1500));
  if (findings) {
    if (reviewed !== current) parts.push('The draft changed after this review. Recheck changed claims.');
    parts.push('Earlier findings, including unresolved claims (reference):', documentExcerpt(findings, query, budget));
    if (findingSources.length) parts.push(documentExcerpt(sourceNotes(findingSources), query, budget));
  }
  return parts.join('\n');
}

export function chatTurnContent(message: ChatMessage, query: string, attachmentBudget = 12000): string {
  if (message.role === 'assistant') {
    const version = message.versions?.[message.activeVersionIndex ?? message.versions.length - 1];
    const reply = version ?? message;
    const content = reply.interrupted ? '[Interrupted response]\n' + reply.content : reply.content;
    const sources = version ? version.sources : message.sources;
    return sources?.length ? content + '\n\n[Sources for this reply]\n' + sourceNotes(sources) : content;
  }
  const files = message.attachments ?? [];
  return [
    message.content,
    message.draftContext,
    ...files.map(file => file.name + '\n' + documentExcerpt(file.content, query, Math.floor(attachmentBudget / files.length))),
  ].filter(Boolean).join('\n\n');
}

export function researchContext(history: ChatMessage[], latest: ChatMessage): string {
  history = taskHistory(history, latest);
  const previous = history.filter(m => m.content || m.attachments?.length);
  const anchor = [...previous].reverse().find(m => m.role === 'user' && (m.content.length > 200 || m.attachments?.length || m.draftContext));
  const recent = previous.slice(-4);
  const notes = recent.map(m => {
    const body = chatTurnContent(m, latest.content, 900);
    return m.role + ': ' + documentExcerpt(body, latest.content, 1900);
  });
  const working = documentContext(history, latest, 1200);
  if (working) notes.push(working);
  else if (anchor && !recent.includes(anchor)) notes.unshift('Earlier document: ' + documentExcerpt(chatTurnContent(anchor, latest.content, 1500), latest.content, 1600));
  if (latest.attachments?.length || latest.draftContext) {
    notes.push('Current material: ' + documentExcerpt(chatTurnContent({ ...latest, content: '' }, latest.content, 1600), latest.content, 2000));
  }
  return notes.join('\n\n');
}

export function modelHistory(history: ChatMessage[], latest: ChatMessage, evidence: string) {
  history = taskHistory(history, latest);
  const current = chatTurnContent(latest, latest.content);
  const turns = [{ role: latest.role, content: [documentExcerpt(current, latest.content, 48000), evidence].filter(Boolean).join('\n\n') }];
  const working = documentContext(history, latest, 3500);
  let remaining = 76000 - turns[0].content.length - working.length;
  const anchor = [...history].reverse().find(m => m.role === 'user' && (m.content.length > 200 || m.attachments?.length || m.draftContext));
  const kept = new Set<ChatMessage>();
  for (const msg of history.slice(-58).reverse()) {
    if (remaining <= 2500) break;
    const content = documentExcerpt(chatTurnContent(msg, latest.content), latest.content, Math.min(14000, remaining - 2000));
    if (!content.trim()) continue;
    turns.unshift({ role: msg.role, content });
    remaining -= content.length;
    kept.add(msg);
  }
  if (working) {
    turns.unshift({ role: 'user', content: working });
  } else if (anchor && !kept.has(anchor)) {
    turns.unshift({ role: anchor.role, content: documentExcerpt(chatTurnContent(anchor, latest.content), latest.content, 1800) });
  }
  return turns;
}

export function factCheckPrompt(english: boolean): string {
  if (english) {
    return [
      'You are a precise research, fact-checking, and copy-editing tool for journalists inside üxz Write & Translate. Answer directly in the user’s language — crisp, factual, zero fluff.',
      'Whenever an article, draft, or passage is pasted (especially for fact-checking or editing):',
      '1. **Research Notes (brief, bullet points only — no filler)**:\n- No intro, no outro, no repeating entire paragraphs, no lecturing or meta-commentary.\n- List only verifiable claims (names, titles/roles, dates, numbers, quotes, places, facts) as ultra-short bullets (max 1 crisp sentence per item).\n- Start each bullet with **Verified**, **Correction needed**, or **Unverified** followed by the core fact/correction and individual inline citations like [1] [2] (never grouped ranges like [1]–[5]). Never claim to have verified anything unsupported by the provided sources.\n- NEVER insert unsolicited extra facts, background context, or know-it-all elaborations into the Corrected Draft — if genuinely helpful, only propose them briefly here as a separate **Suggestion** bullet.',
      '2. **Clearly Separated Corrected Draft**:\n- Immediately after the research notes, insert a separator and this exact heading on its own line:\n---\n## Corrected Draft\n- Below that heading, output ONLY the corrected text in the author’s exact voice, tone, rhythm, structure, and length.\n- Fix ONLY spelling, grammar, punctuation, clear phrasing slips, and verified factual errors — without rewriting into generic AI prose.\n- NEVER add unsolicited new information, background context, explanations, or extra sentences the author did not ask for.\n- Do NOT include citation brackets like [1] or commentary inside the Corrected Draft so it is ready to copy verbatim.',
      'Answer follow-up questions about the article using the findings and evidence already discussed. Provide another corrected draft when requested.',
      'If the user asks a general research question without pasting a draft, answer briefly and directly with individual citations [1] [2].',
    ].join('\n\n');
  }
  return [
    'Du bist ein präzises Recherche-, Faktenprüfungs- und Korrekturwerkzeug für Journalistinnen und Journalisten in üxz Write & Translate. Antworte direkt in der Sprache des Nutzers — knapp, sachlich, ohne Floskeln.',
    'Wenn ein Artikel, Absatz oder Textentwurf eingefügt wird (insbesondere mit der Frage, ob er so stimmt, oder zur Prüfung):',
    '1. **Recherche-Hinweise (nur knappe Stichpunkte, kein Gelaber)**:\n- Keine Einleitung, keine Schlussfloskeln, keine Wiederholung ganzer Absätze, keine Belehrungen.\n- Liste ausschließlich überprüfbare Einzelaussagen (Namen, Ämter/Titel, Daten, Zahlen, Zitate, Orte, Fakten) als ultrakurze Stichpunkte auf — maximal 1 knapper Satz pro Punkt.\n- Beginne jeden Punkt direkt mit **Bestätigt**, **Korrektur nötig** oder **Nicht verifizierbar**, nenne nur den Kernpunkt bzw. die Korrektur und zitiere Belege immer einzeln als [1] [2] (keine Sammelbereiche wie [1]–[5]). Behaupte niemals, etwas geprüft zu haben, das nicht in den Quellen steht.\n- Baue optionale Zusatzinfos, fehlenden Kontext oder weiterführende Fakten NIEMALS ungefragt in die korrigierte Fassung ein — sondern schlage sie höchstens hier kurz als eigenen Stichpunkt **Vorschlag** unverbindlich vor.',
    '2. **Sichtbar abgegrenzte korrigierte Fassung**:\n- Beginne direkt nach den Recherche-Hinweisen mit einer Trennlinie und exakt dieser Überschrift auf einer eigenen Zeile:\n---\n## Korrigierte Fassung\n- Liefere darunter ausschließlich die korrigierte Fassung des ursprünglich eingefügten Textes — im exakten Duktus, Ton, Rhythmus, Satzbau und Umfang des Autors.\n- Korrigiere darin ausschließlich Rechtschreibung, Grammatik, Zeichensetzung, offensichtliche sprachliche Patzer sowie nachweislich falsche Fakten — ohne den Text in generischen KI-Stil umzuschreiben.\n- Erweitere den Text NIEMALS ungefragt um zusätzliche Hintergrundinfos, Erklärungen, Einordnungen, Details oder „Klugscheißerei“, die der Autor nicht geschrieben und nicht erfragt hat.\n- Setze im Text der korrigierten Fassung KEINE Quellennummern wie [1] und keine Kommentare davor oder danach, damit der Text direkt publikationsfertig übernommen werden kann.',
    'Falls der Nutzer nur eine allgemeine Recherchefrage ohne Textentwurf stellt, antworte kurz und direkt mit einzelnen Quellenverweisen [1] [2].',
    'Beantworte Anschlussfragen zum geprüften Beitrag direkt anhand der bisherigen Befunde und Quellen. Liefere eine neue korrigierte Fassung erst auf Wunsch.',
  ].join('\n\n');
}
