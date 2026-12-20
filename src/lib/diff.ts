import type { DiffToken } from '../types';

/**
 * Tokenizes text into words, punctuation marks, and whitespace segments
 * so word-level diffs preserve exact formatting and line breaks.
 */
function tokenize(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/\s+|[\p{L}\p{N}_-]+|[^\s\p{L}\p{N}_-]+/gu);
  return matches ?? [];
}

const MAX_DP_CELLS = 400_000;

function runWordLcsDp(midA: string[], midB: string[], tokens: DiffToken[]): void {
  const m = midA.length;
  const n = midB.length;
  if (m === 0 && n > 0) {
    tokens.push({ type: 'add', value: midB.join('') });
    return;
  }
  if (n === 0 && m > 0) {
    tokens.push({ type: 'remove', value: midA.join('') });
    return;
  }
  if (m === 0 || n === 0) return;

  if (m * n > MAX_DP_CELLS) {
    tokens.push({ type: 'remove', value: midA.join('') });
    tokens.push({ type: 'add', value: midB.join('') });
    return;
  }

  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);

  for (let i = m - 1; i >= 0; i--) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[rowOffset + j] = dp[nextRowOffset + (j + 1)] + 1;
      } else {
        const down = dp[nextRowOffset + j];
        const right = dp[rowOffset + (j + 1)];
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      tokens.push({ type: 'equal', value: midA[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      tokens.push({ type: 'remove', value: midA[i] });
      i++;
    } else {
      tokens.push({ type: 'add', value: midB[j] });
      j++;
    }
  }
  while (i < m) {
    tokens.push({ type: 'remove', value: midA[i] });
    i++;
  }
  while (j < n) {
    tokens.push({ type: 'add', value: midB[j] });
    j++;
  }
}

function diffByParagraphs(origMid: string, refMid: string, tokens: DiffToken[]): boolean {
  const pA = origMid.split(/(?<=\n)/);
  const pB = refMid.split(/(?<=\n)/);
  const pm = pA.length;
  const pn = pB.length;
  if (pm <= 1 && pn <= 1) return false;
  if (pm * pn > 100_000) return false;

  const cols = pn + 1;
  const dp = new Int32Array((pm + 1) * cols);
  for (let i = pm - 1; i >= 0; i--) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = pn - 1; j >= 0; j--) {
      if (pA[i] === pB[j]) {
        dp[rowOffset + j] = dp[nextRowOffset + (j + 1)] + 1;
      } else {
        const down = dp[nextRowOffset + j];
        const right = dp[rowOffset + (j + 1)];
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const flushPendingPair = (remLines: string[], addLines: string[]) => {
    if (remLines.length === 0 && addLines.length === 0) return;
    if (remLines.length === 0) {
      tokens.push({ type: 'add', value: addLines.join('') });
    } else if (addLines.length === 0) {
      tokens.push({ type: 'remove', value: remLines.join('') });
    } else {
      const tA = tokenize(remLines.join(''));
      const tB = tokenize(addLines.join(''));
      let ps = 0;
      while (ps < tA.length && ps < tB.length && tA[ps] === tB[ps]) ps++;
      let peA = tA.length - 1;
      let peB = tB.length - 1;
      while (peA >= ps && peB >= ps && tA[peA] === tB[peB]) {
        peA--;
        peB--;
      }
      if (ps > 0) tokens.push({ type: 'equal', value: tA.slice(0, ps).join('') });
      runWordLcsDp(tA.slice(ps, peA + 1), tB.slice(ps, peB + 1), tokens);
      if (peA + 1 < tA.length) tokens.push({ type: 'equal', value: tA.slice(peA + 1).join('') });
    }
    remLines.length = 0;
    addLines.length = 0;
  };

  let i = 0;
  let j = 0;
  const remLines: string[] = [];
  const addLines: string[] = [];
  while (i < pm && j < pn) {
    if (pA[i] === pB[j]) {
      flushPendingPair(remLines, addLines);
      tokens.push({ type: 'equal', value: pA[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      remLines.push(pA[i]);
      i++;
    } else {
      addLines.push(pB[j]);
      j++;
    }
  }
  while (i < pm) {
    remLines.push(pA[i]);
    i++;
  }
  while (j < pn) {
    addLines.push(pB[j]);
    j++;
  }
  flushPendingPair(remLines, addLines);
  return true;
}

/**
 * Computes a word-level Longest Common Subsequence (LCS) diff between original and refined text.
 * Uses prefix/suffix trimming, paragraph-level fallback, and a capped typed DP table for predictable UI speed.
 */
export function computeWordDiff(original: string, refined: string): {
  tokens: DiffToken[];
  addedCount: number;
  removedCount: number;
  changeCount: number;
} {
  if (original === refined) {
    return {
      tokens: original ? [{ type: 'equal', value: original }] : [],
      addedCount: 0,
      removedCount: 0,
      changeCount: 0,
    };
  }

  const a = tokenize(original);
  const b = tokenize(refined);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }

  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const tokens: DiffToken[] = [];

  if (start > 0) {
    tokens.push({ type: 'equal', value: a.slice(0, start).join('') });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  if (midA.length * midB.length > MAX_DP_CELLS) {
    const midOrig = midA.join('');
    const midRef = midB.join('');
    if (!diffByParagraphs(midOrig, midRef, tokens)) {
      if (midOrig) tokens.push({ type: 'remove', value: midOrig });
      if (midRef) tokens.push({ type: 'add', value: midRef });
    }
  } else {
    runWordLcsDp(midA, midB, tokens);
  }

  if (endA + 1 < a.length) {
    tokens.push({ type: 'equal', value: a.slice(endA + 1).join('') });
  }

  // Merge consecutive tokens of the same type for clean rendering
  const merged: DiffToken[] = [];
  for (const token of tokens) {
    if (!token.value) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.type === token.type) {
      prev.value += token.value;
    } else {
      merged.push({ ...token });
    }
  }

  // Reorder consecutive remove+add pairs cleanly and count non-whitespace changes
  let addedCount = 0;
  let removedCount = 0;
  let changeCount = 0;

  for (let idx = 0; idx < merged.length; idx++) {
    const t = merged[idx];
    const hasContent = /\S/.test(t.value);
    if (!hasContent) continue;
    if (t.type === 'add') {
      addedCount++;
      const prev = merged[idx - 1];
      if (!prev || prev.type !== 'remove') {
        changeCount++;
      }
    } else if (t.type === 'remove') {
      removedCount++;
      changeCount++;
    }
  }

  return { tokens: merged, addedCount, removedCount, changeCount };
}

export interface SentenceSpan {
  index: number;
  text: string;
  start: number;
  end: number;
  isSentence: boolean;
}

/**
 * Splits text into clickable sentence spans while preserving exact whitespace/newlines.
 */
export function splitIntoSentenceSpans(text: string): SentenceSpan[] {
  if (!text) return [];
  const spans: SentenceSpan[] = [];
  const regex = /([^\n.!?]+(?:[.!?]+["'»”)]*|\n|$))|(\n+)/g;
  let match: RegExpExecArray | null;
  let lastIndex = 0;
  let sentenceCounter = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      spans.push({
        index: -1,
        text: text.slice(lastIndex, match.index),
        start: lastIndex,
        end: match.index,
        isSentence: false,
      });
    }

    const segment = match[0];
    const trimmed = segment.trim();
    const isRealSentence = trimmed.length >= 4 && /\p{L}/u.test(trimmed);

    if (isRealSentence) {
      // Separate leading whitespace so hover highlight wraps only the sentence text
      const leadingMatch = segment.match(/^(\s*)/);
      const trailingMatch = segment.match(/(\s*)$/);
      const leadLen = leadingMatch ? leadingMatch[1].length : 0;
      const trailLen = trailingMatch ? trailingMatch[1].length : 0;

      if (leadLen > 0) {
        spans.push({
          index: -1,
          text: segment.slice(0, leadLen),
          start: match.index,
          end: match.index + leadLen,
          isSentence: false,
        });
      }

      const coreStart = match.index + leadLen;
      const coreEnd = match.index + segment.length - trailLen;
      if (coreEnd > coreStart) {
        spans.push({
          index: sentenceCounter++,
          text: text.slice(coreStart, coreEnd),
          start: coreStart,
          end: coreEnd,
          isSentence: true,
        });
      }

      if (trailLen > 0) {
        spans.push({
          index: -1,
          text: segment.slice(segment.length - trailLen),
          start: coreEnd,
          end: match.index + segment.length,
          isSentence: false,
        });
      }
    } else {
      spans.push({
        index: -1,
        text: segment,
        start: match.index,
        end: match.index + segment.length,
        isSentence: false,
      });
    }

    lastIndex = match.index + segment.length;
    if (match[0].length === 0) break;
  }

  if (lastIndex < text.length) {
    spans.push({
      index: -1,
      text: text.slice(lastIndex),
      start: lastIndex,
      end: text.length,
      isSentence: false,
    });
  }

  return spans;
}

export function countTextStats(text: string): { words: number; chars: number } {
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  return { words, chars: text.length };
}

function stripPunctuationAndSpace(value: string): string {
  return value.replace(/[\s\p{P}]/gu, '');
}

function isOnlyPunctuationDiff(before: string, after: string): boolean {
  const bCore = stripPunctuationAndSpace(before);
  const aCore = stripPunctuationAndSpace(after);
  return bCore.length > 0 && bCore === aCore && before !== after;
}

function isPurePunctuationToken(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && /^[\p{P}]+$/u.test(trimmed);
}

function buildSurroundingContextBefore(equalText: string, maxChars = 34): string {
  if (!equalText) return '';
  const lineBreakIdx = equalText.lastIndexOf('\n');
  const sliceFromLine = lineBreakIdx >= 0 ? equalText.slice(lineBreakIdx + 1) : equalText;
  if (!sliceFromLine) return '';

  const trimmedStart = sliceFromLine.replace(/^\s+/, '');
  if (trimmedStart.length <= maxChars) {
    return trimmedStart;
  }

  const tail = trimmedStart.slice(-maxChars);
  const firstSpace = tail.search(/\s/);
  const cleanTail = firstSpace > 0 ? tail.slice(firstSpace + 1) : tail;
  return cleanTail ? `…${cleanTail}` : '';
}

function buildSurroundingContextAfter(equalText: string, maxChars = 34): string {
  if (!equalText) return '';
  const lineBreakIdx = equalText.indexOf('\n');
  const sliceToLine = lineBreakIdx >= 0 ? equalText.slice(0, lineBreakIdx) : equalText;
  if (!sliceToLine) return '';

  const trimmedEnd = sliceToLine.replace(/\s+$/, '');
  if (trimmedEnd.length <= maxChars) {
    return trimmedEnd;
  }

  const head = trimmedEnd.slice(0, maxChars);
  const lastSpace = head.lastIndexOf(' ');
  const cleanHead = lastSpace > 0 ? head.slice(0, lastSpace) : head;
  return cleanHead ? `${cleanHead}…` : '';
}

/**
 * Extracts structured Before -> After hunks with exact offsets in refinedText
 * plus surrounding before/after prose context so each edit is understandable on its own.
 */
export function extractDiffHunks(original: string, refined: string): Array<{
  id: string;
  before: string;
  after: string;
  contextBefore: string;
  contextAfter: string;
  refinedStart: number;
  refinedEnd: number;
  category: 'zeichensetzung' | 'rechtschreibung' | 'pending';
  reason?: string;
}> {
  const { tokens } = computeWordDiff(original, refined);
  const hunks: Array<{
    id: string;
    before: string;
    after: string;
    contextBefore: string;
    contextAfter: string;
    refinedStart: number;
    refinedEnd: number;
    category: 'zeichensetzung' | 'rechtschreibung' | 'pending';
    reason?: string;
  }> = [];

  let refinedCursor = 0;
  let i = 0;
  let seq = 0;

  while (i < tokens.length) {
    const token = tokens[i];
    if (token.type === 'equal') {
      refinedCursor += token.value.length;
      i++;
      continue;
    }

    const prevToken = i > 0 ? tokens[i - 1] : null;
    const prevEqualText = prevToken && prevToken.type === 'equal' ? prevToken.value : '';

    let removed = '';
    let added = '';
    const startOffset = refinedCursor;

    while (i < tokens.length && tokens[i].type !== 'equal') {
      if (tokens[i].type === 'remove') {
        removed += tokens[i].value;
      } else if (tokens[i].type === 'add') {
        added += tokens[i].value;
        refinedCursor += tokens[i].value.length;
      }
      i++;
    }

    const nextToken = i < tokens.length ? tokens[i] : null;
    const nextEqualText = nextToken && nextToken.type === 'equal' ? nextToken.value : '';

    const endOffset = refinedCursor;
    const beforeTrimmed = removed.trim();
    const afterTrimmed = added.trim();

    if (!beforeTrimmed && !afterTrimmed) {
      continue;
    }

    let category: 'zeichensetzung' | 'rechtschreibung' | 'pending' = 'pending';
    let reason: string | undefined;

    if (
      (isPurePunctuationToken(beforeTrimmed) && !afterTrimmed) ||
      (!beforeTrimmed && isPurePunctuationToken(afterTrimmed)) ||
      (isPurePunctuationToken(beforeTrimmed) && isPurePunctuationToken(afterTrimmed)) ||
      isOnlyPunctuationDiff(beforeTrimmed, afterTrimmed)
    ) {
      category = 'zeichensetzung';
      reason = 'Zeichensetzung';
    } else if (
      beforeTrimmed.length > 0 &&
      afterTrimmed.length > 0 &&
      beforeTrimmed.toLowerCase() === afterTrimmed.toLowerCase()
    ) {
      category = 'rechtschreibung';
      reason = 'Groß-/Kleinschreibung';
    }

    hunks.push({
      id: `chg-${seq++}`,
      before: removed,
      after: added,
      contextBefore: buildSurroundingContextBefore(prevEqualText),
      contextAfter: buildSurroundingContextAfter(nextEqualText),
      refinedStart: startOffset,
      refinedEnd: endOffset,
      category,
      reason,
    });
  }

  return hunks;
}

export interface ParagraphChunk {
  text: string;
  separatorAfter: string;
}

/**
 * Splits multi-paragraph text along blank lines into balanced chunks
 * while preserving exact inter-paragraph separators.
 */
export function splitIntoParagraphChunks(text: string, maxChunkChars = 2400): ParagraphChunk[] {
  if (!text.trim()) return [];
  const parts = text.split(/(\r?\n\s*\r?\n+)/);
  const paragraphs: ParagraphChunk[] = [];
  const limit = Math.max(2, Math.floor(maxChunkChars) || 2400);

  for (let i = 0; i < parts.length; i += 2) {
    const body = parts[i] ?? '';
    const sep = parts[i + 1] ?? '';
    if (body.length === 0 && paragraphs.length > 0) {
      paragraphs[paragraphs.length - 1].separatorAfter += sep;
      continue;
    }
    let rest = body;
    while (rest.length > limit) {
      const window = rest.slice(0, limit);
      const boundary = window.search(/(?<=[.!?])\s+[^.!?]*$/);
      const gap = boundary > limit / 2 ? boundary : window.search(/\s+\S*$/);
      let cut = gap > 0 ? gap : limit;
      if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
      const separatorAfter = rest.slice(cut).match(/^\s+/)?.[0] ?? '';
      paragraphs.push({ text: rest.slice(0, cut), separatorAfter });
      rest = rest.slice(cut + separatorAfter.length);
    }
    if (rest) paragraphs.push({ text: rest, separatorAfter: sep });
    else if (paragraphs.length) paragraphs[paragraphs.length - 1].separatorAfter += sep;
    else paragraphs.push({ text: '', separatorAfter: sep });
  }

  const chunks: ParagraphChunk[] = [];
  for (const para of paragraphs) {
    const prev = chunks[chunks.length - 1];
    if (
      prev &&
      prev.text.length + prev.separatorAfter.length + para.text.length <= limit
    ) {
      prev.text = prev.text + prev.separatorAfter + para.text;
      prev.separatorAfter = para.separatorAfter;
    } else {
      chunks.push({ text: para.text, separatorAfter: para.separatorAfter });
    }
  }

  return chunks;
}

