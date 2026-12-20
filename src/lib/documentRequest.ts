import type { ChatMessage } from '../types';

export function isFactCheck(instruction: string) {
  return /(?:fakten(?:[- ]?check|prüfung)?\b|faktisch|fact[- ]?check|check\b.*\bfacts\b|auf (?:inhaltliche )?richtigkeit)/i.test(instruction)
    && !/(?:ohne|kein\w*|without|no)\s+(?:fakten|fact)/i.test(instruction);
}

export function isDocumentCorrection(instruction: string): boolean {
  const command = instruction.trim();
  if (command.length > 450 || /\b(absatz|satz|passage|auswahl|stelle|paragraph|sentence|selection|excerpt)\b/i.test(command) && !/\b(alle|jeden|every|all)\b/i.test(command)) return false;
  return /^(?:(?:bitte|please)\s+)?(?:korrigier(?:e|en)?|überarbeite|lektorier(?:e|en)?|proofread|correct|copyedit|revise)\b/i.test(command)
    || isFactCheck(command) && /^(?:(?:bitte|please|kannst du|can you)\s+)?(?:fakten[- ]?check|faktenprüfung|fact[- ]?check|prüfe?\b|überprüfe?\b|check\b|(?:mach[e]?|erstell[e]?)\b.*fakten|.*\b(?:prüfen|überprüfen|faktencheck machen)\b)/i.test(command)
    || /\b(?:vollkorrektur|korrigierte fassung|corrected (?:draft|version))\b/i.test(command) && !command.endsWith('?')
    || /^(?:kannst du|würdest du|could you|can you)\b.*\b(?:korrigieren|lektorieren|überarbeiten|proofread|correct|revise)\b/i.test(command);
}

// An explicit return cue directs the conversation. Only the instruction after
// the cue should be parsed as a document request or a confirmation.
export function taskReference(content: string) {
  const match = content.trim().match(/^(?:bitte\s+)?(?:zurück (?:zu|zum|zur)|back to|return to)\s+([^:\n!?]{1,100}?)(?:\s*(?::|\n|[–—]|[.,]\s+)\s*([\s\S]*)|[.!?]?)$/i);
  if (!match) return null;
  if (/^(?:(?:der|dem|the)\s+)?(?:(?:ursprünglichen|letzten|vorherigen|previous|original)\s+)?(?:version|fassung|original|originaltext|auswahl|editor|draft)\b/i.test(match[1])) return null;
  const subject = match[1].replace(/^(?:(?:dem|der|the)\s+)?(?:artikel|text|thema|beitrag|entwurf|article|draft|topic)\s+(?:über|zu[mr]?|on|about)\s+/i, '').trim();
  return { subject, instruction: match[2]?.trim() ?? '' };
}

export function correctionRequest(content: string) {
  content = taskReference(content)?.instruction ?? content;
  const separator = content.search(/[\r\n]|:(?=\s|$)/);
  const first = (separator >= 0 ? content.slice(0, separator) : content).trim();
  if (isDocumentCorrection(first)) {
    if (content[separator] === ':' && (/\b(?:wichtig|achtung|bitte beachten|hinweis|vorgabe|beachte|wichtig dabei|important|note|caution)$/i.test(first)
      || isFactCheck(first) && !content.includes('\n') && content.slice(separator + 1).trim().endsWith('?'))) {
      const [instruction, ...body] = content.split(/\r?\n/);
      return { instruction, pasted: body.join('\n').trim() };
    }
    return { instruction: first, pasted: separator >= 0 ? content.slice(separator + 1).trim() : '' };
  }
  const lastBreak = content.trimEnd().lastIndexOf('\n');
  const last = content.slice(lastBreak + 1).trim();
  if (lastBreak >= 0 && isDocumentCorrection(last)) return { instruction: last, pasted: content.slice(0, lastBreak).trim() };
  return null;
}

export function documentRole(message: Pick<ChatMessage, 'content' | 'attachments' | 'draftContext' | 'documentRole'>): ChatMessage['documentRole'] {
  if (message.documentRole) return message.documentRole;
  const request = correctionRequest(message.content);
  if (message.draftContext?.includes('Selected passage:') && !request ||
      message.draftContext?.includes('Return just the replacement text for the selected passage.') ||
      !request && /\b(?:absatz|satz|passage|auswahl|stelle|paragraph|sentence|selection|excerpt)\b/i.test(message.content.split(/[:\n]/, 1)[0].slice(0, 180))) return 'passage';
  if (request?.pasted || message.attachments?.length ||
      /^(?:prüfe|recherchiere|check|review|hier ist (?:der|mein) (?:text|beitrag|entwurf))[^:\n]{0,170}[:\n]\s*\S/i.test(message.content)) return 'source';
  // A pasted headline and body may be sent before the editing instruction.
  const text = message.content.trim();
  if (!request && !/^(?:bitte|kannst|könntest|mach|schreib\w*|vergleiche?|welche\w*|please|can you|compare)\b/i.test(text)
    && (/^[^\n]{3,160}\n\s*\S[^\n]{15,}[.!?]/.test(text) || (text.length > 300 && /[.!]\s+\p{Lu}/u.test(text)))) return 'source';
  return 'discussion';
}
