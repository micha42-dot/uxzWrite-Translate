import type { ChatMessage } from '../types';
import { correctionRequest, documentRole, taskReference } from './documentRequest.ts';

export function isBareFollowUp(text: string): boolean {
  const phrase = (taskReference(text)?.instruction ?? text).trim().toLowerCase()
    .replace(/\s+/g, ' ').replace(/^[„“"'«]+|[.,!?…”“"'»]+$/g, '').trim();
  const plain = phrase.replace(/^(?:und|aber|also|and|but)\s+/, '')
    .replace(/\b(?:bitte|wirklich|noch(?: einmal|mal)?|jetzt|denn|auch|eigentlich|genau|ganz|alles|so|please|again|really)\b/g, '')
    .replace(/\s+/g, ' ').trim();
  if (/^(?:(?:kannst|könntest|würdest) du (?:das|es) (?:nachprüfen|prüfen|überprüfen|checken|belegen|bestätigen|verifizieren)|(?:passt|stimmt) (?:das|es)|(?:kann|darf) (?:ich|man) das (?:veröffentlichen|schreiben|stehen lassen|übernehmen)|(?:can|could) you (?:check|verify|confirm) (?:that|this|it))$/.test(plain)) return true;
  return /^(?:(?:und|aber|also|and|but|so)\s+)?(?:stimmt (?:das|dies|es)(?: (?:jetzt|denn|wirklich|auch|nun|so|alles|noch|überhaupt|oder nicht))*|ist (?:das|dies|es)(?: (?:so|jetzt|wirklich))* (?:richtig|korrekt|wahr)|sicher|bist du (?:dir )?(?:da )?(?:wirklich )?sicher|is (?:that|this|it)(?: really)? (?:right|true|correct|accurate)|are you sure|weiter(?: so)?|mach weiter|continue|go on|really|wirklich)$/.test(phrase);
}

export type TaskChoice = 'auto' | 'new' | 'continue';
type Request = Pick<ChatMessage, 'content' | 'attachments' | 'documentRole' | 'taskStart' | 'resumeTaskId'>;

// Common instructions and question words do not identify the subject of an article.
const generic = new Set((
  'bitte kannst könntest würdest soll sollst jetzt noch einmal wieder auch denn aber dann mal mir dir mich uns ' +
  'macht machen hoch groß erklär erklären erklärt erzähl erzählen erzähle wissen ' +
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
  // Shared qualifiers such as a location are weak evidence. Prefer the
  // subject before the qualifier over any incidental overlap in the history.
  const focus = subject.split(/\s+(?:in|bei|aus|near)\s+/i)[0];
  const focused = terms(focus);
  const words = new Set(focused.length ? focused : terms(subject));
  if (!words.size) return true;
  const recent = previous.slice(-6);
  const hits = new Set<string>();
  const anchor = [...previous].reverse().find(m => m.role === 'user' && (m.documentRole === 'source' || m.attachments?.length || m.correctionDraft));
  if (anchor && !recent.includes(anchor)) recent.push(anchor);
  for (const msg of recent) {
    const active = msg.versions?.[msg.activeVersionIndex ?? msg.versions.length - 1];
    const material = [active?.content ?? msg.content, msg.correctionDraft, ...(msg.attachments ?? []).map(f => f.content)];
    for (const text of material) {
      if (!text) continue;
      for (const word of terms(text.slice(0, 12000))) {
        if (words.has(word)) hits.add(word);
      }
    }
  }
  return hits.size > 0 && (words.size === 1 || hits.size >= 2 ||
    // Explicit possessors identify a continuing subject even for a new metric.
    /\b(?:von|of)\s+/i.test(subject) && hits.has([...words].at(-1)!));
}

export function startsTask(previous: ChatMessage[], message: Request): boolean {
  if (message.taskStart !== undefined) return message.taskStart;
  if (message.resumeTaskId) return false;
  if (!previous.length || message.documentRole === 'saved' || message.documentRole === 'decision') return false;
  const text = message.content.trim();
  const lead = text.replace(/^(?:bitte )?(?:fakten[- ]?check|fact[- ]?check|faktenprüfung)\s*:\s*(?=[^\n]+\?$)/i, '')
    .split(/[:\r\n]/, 1)[0].slice(0, 300);
  if (/^(?:(?:jetzt|nun|bitte|und|now|please)\s+)*(?:(?:ein[e]?\s+)?(?:neu|ander|nächst)(?:e|er|es|en)\s+(?:aufgabe|thema|frage|beitrag|artikel|text|entwurf)|themenwechsel|unabhängig (?:davon|vom bisherigen)|(?:new|next|different|unrelated) (?:task|topic|article|draft|question))\b/i.test(lead)) return true;

  // A file or pasted excerpt can also be evidence for the current discussion.
  if (/\b(?:vergleiche?|vergleich mit|gegenüberstellen|wie zuvor|wie eben|vorherig\w*|bisherig\w*|letzten (?:text|artikel|beitrag)|als (?:beleg|quelle)|zum selben|compare|previous|earlier|same (?:article|draft|topic)|as evidence)\b/i.test(lead)) return false;
  const role = documentRole(message);
  if (role === 'passage') return false;
  if (role === 'source' || message.attachments?.length) return true;
  if (!text || isBareFollowUp(text) || message.documentRole === 'editor') return false;
  if (/^(?:bitte\s+)?(?:noch\s+)?(?:etwas\s+)?(?:knapper|kürzer|präziser|lebendiger|sachlicher|verständlicher|ausführlicher|lockerer|kürzen|straffen|weniger werblich)\b/i.test(lead)
    || /^(?:das|es)\s+(?:geht|klingt|wirkt|liest sich|gefällt|ist mir)\b/i.test(lead)
    || /^(?:klingt|wirkt|liest sich)\s+(?:mir |noch |zu |etwas )/i.test(lead)) return false;

  // Resolve article-specific requests before general references such as "den Text".
  const named = lead.match(/\b(?:artikel|text|beitrag|entwurf|fakten|thema|article|draft|facts)\s+(?:über|zu[mr]?|about|on)\s+(.+)/i);
  if (named && !/^(?:dies|demselben|selb|das gleiche|the same)/i.test(named[1])) return !related(named[1], previous);
  if (/\b(?:das|es)\s+(?:(?:noch|bitte|etwas|mal|genauer|ausführlicher|einfacher)\s+)*(?:erklär|erläuter|formulier|beschreib|ausführ|lebendiger|knackiger|prägnanter|verständlicher|anschaulicher)/i.test(lead)
    || /(?<!\p{L})(?:headline|überschrift|titel|teaser|vorspann|einleitung|schluss|title)\b/iu.test(lead)
      && !/(?:^|\s)(?:über|zum|zur|about|for|für)\s+/i.test(lead)) return false;
  if (/\b(?:dazu|dafür|daran|davon|dort|hierzu|darauf|damit|daraus|dabei|darin|hierfür|nochmal|erneut|dein(?:e|en|er|em|es)?|your (?:answer|sources)|again|continue)\b/i.test(lead)) return false;
  if (/^(?:und|aber|and|but)\s+(?:wie (?:viele?|hoch)|how (?:many|much))\b/i.test(lead)
    && terms(lead).length >= 2) return !related(lead, previous);
  if (/^(?:und|aber|and|but)\b|\b(?:das (?:so|bitte|noch|geändert)|sicher|weiter|diese[snmr]?|obige\w*|markierung|auswahl|absatz|passage|fassung|version|original\w*|editor|kürzer|länger|it|that|this|those|selection)\b/i.test(lead)) return false;
  if (/\b(?:den|dem|des|meinen|unseren|the|my)\s+(?:ganzen |gesamten )?(?:text|beitrag|artikel|entwurf|draft|article)\b/i.test(lead)) return false;
  if (/^(?:bitte\s+)?(?:korrigier\w*|überarbeite|lektorier\w*|kürze|formuliere|fass[e]?|proofread|revise|rewrite|shorten|summarize)\b/i.test(lead)) return false;
  const standalone = /^(?:(?:bitte|please|kannst du|can you)\s+)*(?:recherchier\w*|such\w*|finde|schreib\w*|erstell\w*|erklär\w*|prüfe?|überprüfe?|faktencheck|research|write|find|explain|check)\b/i.test(lead);
  const subject = terms(lead);
  if (!standalone && subject.length < 2 && !/^(?:wie viele?|how (?:many|much))\s/i.test(lead)) return false;
  return !related(lead, previous);
}

// Group by the opening turn, retaining chronological order within each task.
// Only backward references in this chat are valid. A missing root (e.g. in a
// truncated branch) must not silently attach a message to the current article.
export function conversationTasks(history: ChatMessage[]) {
  const groups = new Map<string, ChatMessage[]>();
  let active: ChatMessage[] = [];
  for (const [index, msg] of history.entries()) {
    if (msg.role === 'user' && msg.resumeTaskId && !msg.taskStart) {
      active = groups.get(msg.resumeTaskId) ?? [];
    } else if (msg.role === 'user' && startsTask(active, msg)) {
      active = [];
    }
    if (!active.length) groups.set(msg.id || '#' + index, active);
    active.push(msg);
  }
  return { groups, active };
}

export function taskTitle(messages: ChatMessage[]) {
  const root = messages[0];
  if (!root) return '';
  const article = root.attachments?.[0]?.name || root.correctionDraft || correctionRequest(root.content)?.pasted || root.content;
  return article.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 76);
}

export function referencedTasks(groups: Map<string, ChatMessage[]>, text: string) {
  const reference = taskReference(text);
  if (!reference) return null;
  const tokens = (s: string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
  const wanted = tokens(reference.subject).filter(word => !generic.has(word) && word !== 'zurück');
  if (!wanted.length) return null;
  return [...groups].filter(([, messages]) => {
    const root = messages[0];
    // Match the opening material, never incidental mentions in model answers.
    const words = new Set(tokens([root.content, root.correctionDraft, ...(root.attachments ?? [])
      .flatMap(file => [file.name, file.content.slice(0, 500)])].join(' ').slice(0, 1800)));
    return wanted.every(word => words.has(word));
  }).map(([id]) => id);
}

export function taskHistory(history: ChatMessage[], latest?: Request): ChatMessage[] {
  const { active, groups } = conversationTasks(history);
  if (!latest) return active;
  if (latest.taskStart) return [];
  if (latest.resumeTaskId) return groups.get(latest.resumeTaskId) ?? [];
  if (latest.taskStart === undefined) {
    const matches = referencedTasks(groups, latest.content);
    if (matches) return matches.length === 1 ? groups.get(matches[0])! : [];
  }
  return startsTask(active, latest) ? [] : active;
}
