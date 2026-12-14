import type { ChatMessage } from '../types';
import { documentRole } from './documentRequest.ts';

export function isBareFollowUp(text: string): boolean {
  const phrase = text.trim().toLowerCase().replace(/^[„“"'«]+|[.,!?”“"'»]+$/g, '').trim();
  return /^(?:(?:und|aber|also|and|but|so)\s+)?(?:stimmt (?:das|dies|es)(?: (?:jetzt|denn|wirklich|auch|nun|so))*|ist (?:das|dies|es)(?: (?:so|jetzt|wirklich))* (?:richtig|korrekt|wahr)|sicher|bist du (?:dir )?sicher|is (?:that|this|it)(?: really)? (?:right|true|correct|accurate)|are you sure|weiter(?: so)?|mach weiter|continue|go on|really|wirklich)$/.test(phrase);
}

export type TaskChoice = 'auto' | 'new' | 'continue';
type Request = Pick<ChatMessage, 'content' | 'attachments' | 'documentRole' | 'taskStart'>;

// Common instructions and question words do not identify the subject of an article.
const generic = new Set((
  'bitte kannst könntest würdest soll sollst jetzt noch einmal wieder auch denn aber dann mal mir dir mich uns ' +
  'der die das den dem des ein eine einen einer eines einem zum zur für über von bei und oder mit auf nach aus ' +
  'sich haben hat sind wird gibt ist wie viele viel was wer wann wo warum welche welchen welcher welches ' +
  'aktuell aktuellen aktuelle dieser diese dieses diesem diesen folgenden folgender folgende ganzen gesamte ' +
  'recherchiere recherchieren suche finde prüfe prüfen überprüfe fakten faktencheck korrigiere schreibe erstelle ' +
  'artikel text textentwurf beitrag entwurf thema frage aufgabe fassung quellen quelle belege informationen ' +
  'zahl zahlen aussage aussagen befund befunde behauptung behauptungen genau konkret korrekt richtig ' +
  'steht stehen waren wurde wurden hatte hatten werden sein neue neuen neu nun mache hast verwendet ' +
  'übersicht faktenprüfung ergebnis ergebnisse offen offenen ungeklärt erklärung sagen liefern ' +
  'please could would can you now also the this that what when which where why how many does are for and from ' +
  'about with into research find write check facts fact article draft text sources topic claims still open unresolved'
).split(' '));

function terms(text: string) {
  return (text.toLowerCase().match(/\p{L}[\p{L}\d-]{2,}/gu) ?? []).filter(w => !generic.has(w));
}

function related(subject: string, previous: ChatMessage[]) {
  const words = new Set(terms(subject));
  if (!words.size) return true;
  const recent = previous.slice(-6);
  const anchor = [...previous].reverse().find(m => m.role === 'user' && (m.documentRole === 'source' || m.attachments?.length || m.correctionDraft));
  if (anchor && !recent.includes(anchor)) recent.push(anchor);
  for (const msg of recent) {
    const active = msg.versions?.[msg.activeVersionIndex ?? msg.versions.length - 1];
    const material = [active?.content ?? msg.content, msg.correctionDraft, ...(msg.attachments ?? []).map(f => f.content)];
    if (material.some(s => s && terms(s.slice(0, 12000)).some(w => words.has(w)))) return true;
  }
  return false;
}

export function startsTask(previous: ChatMessage[], message: Request): boolean {
  if (message.taskStart !== undefined) return message.taskStart;
  if (!previous.length || message.documentRole === 'saved' || message.documentRole === 'decision') return false;
  const text = message.content.trim();
  const lead = text.split(/[:\r\n]/, 1)[0].slice(0, 300);
  if (/^(?:(?:jetzt|nun|bitte|und|now|please)\s+)*(?:(?:ein[e]?\s+)?(?:neu|ander|nächst)(?:e|er|es|en)\s+(?:aufgabe|thema|frage|beitrag|artikel|text|entwurf)|themenwechsel|unabhängig (?:davon|vom bisherigen)|(?:new|next|different|unrelated) (?:task|topic|article|draft|question))\b/i.test(lead)) return true;

  // A file or pasted excerpt can also be evidence for the current discussion.
  if (/\b(?:vergleiche?|vergleich mit|gegenüberstellen|wie zuvor|wie eben|vorherig\w*|bisherig\w*|letzten (?:text|artikel|beitrag)|als (?:beleg|quelle)|zum selben|compare|previous|earlier|same (?:article|draft|topic)|as evidence)\b/i.test(lead)) return false;
  const role = documentRole(message);
  if (role === 'passage') return false;
  if (role === 'source' || message.attachments?.length) return true;
  if (!text || isBareFollowUp(text) || message.documentRole === 'editor') return false;

  // Resolve article-specific requests before general references such as "den Text".
  const named = lead.match(/\b(?:artikel|text|beitrag|entwurf|fakten|thema|article|draft|facts)\s+(?:über|zu[mr]?|about|on)\s+(.+)/i);
  if (named && !/^(?:dies|demselben|selb|das gleiche|the same)/i.test(named[1])) return !related(named[1], previous);
  if (/\b(?:dazu|dafür|daran|davon|dort|hierzu|darauf|damit|daraus|dabei|darin|hierfür|nochmal|erneut|dein(?:e|en|er|em|es)?|your (?:answer|sources)|again|continue)\b/i.test(lead)) return false;
  if (/^(?:und|aber|and|but)\b|\b(?:das (?:so|bitte|noch|geändert)|sicher|weiter|diese[snmr]?|obige\w*|markierung|auswahl|absatz|passage|fassung|version|original\w*|editor|kürzer|länger|it|that|this|those|selection)\b/i.test(lead)) return false;
  if (/\b(?:den|dem|des|meinen|unseren|the|my)\s+(?:ganzen |gesamten )?(?:text|beitrag|artikel|entwurf|draft|article)\b/i.test(lead)) return false;
  if (/^(?:bitte\s+)?(?:korrigier\w*|überarbeite|lektorier\w*|kürze|formuliere|fass[e]?|proofread|revise|rewrite|shorten|summarize)\b/i.test(lead)) return false;
  const standalone = /^(?:(?:bitte|please|kannst du|can you)\s+)*(?:recherchier\w*|such\w*|finde|schreib\w*|erstell\w*|erklär\w*|prüfe?|überprüfe?|faktencheck|research|write|find|explain|check)\b/i.test(lead);
  const subject = terms(lead);
  if (!standalone && subject.length < 2) return false;
  return !related(lead, previous);
}

// Only the model-facing window is reduced. Stored turns remain accessible for
// display, export, regeneration and branches. Older chats have no saved flags.
export function taskHistory(history: ChatMessage[], latest?: Request): ChatMessage[] {
  let start = Math.max(0, history.length - 1);
  while (start && !(history[start].role === 'user' && history[start].taskStart)) start--;
  for (let i = start + 1; i < history.length; i++) {
    const m = history[i];
    if (m.role === 'user' && m.taskStart === undefined && startsTask(history.slice(start, i), m)) start = i;
  }
  const active = start ? history.slice(start) : history;
  return latest && startsTask(active, latest) ? [] : active;
}
