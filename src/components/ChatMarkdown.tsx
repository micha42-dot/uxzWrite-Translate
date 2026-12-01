import { Fragment, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy, Languages, PenLine } from 'lucide-react';
import { useUiLang } from '../lib/i18n';
import type { ChatSearchSource } from '../types';

function sanitizeExternalHref(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function getSourceHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

function expandCitationNumbers(token: string): number[] | null {
  // Normalize escaped brackets or fullwidth brackets: \[1\] or 【1】
  const normalized = token
    .replace(/\\\[/g, '[')
    .replace(/\\\]/g, ']')
    .replace(/【/g, '[')
    .replace(/】/g, ']')
    .trim();

  // Handle "[1]–[5]" or "[1]-[5]"
  const bracketRange = normalized.match(/^\[(\d+)\]\s*[–-]\s*\[(\d+)\]$/);
  if (bracketRange) {
    const start = Number(bracketRange[1]);
    const end = Number(bracketRange[2]);
    if (end >= start && end - start <= 10) {
      return Array.from({ length: end - start + 1 }, (_, i) => start + i);
    }
    return [start, end];
  }

  // Handle "[1]", "[1, 3]", "[1; 3]", "[1–5]", "[Quelle 1, 2]", "[Source 1]"
  const inner = normalized
    .slice(1, -1)
    .replace(/^(?:Quellen?|Sources?|Ref\.?)\s*:?\s*/i, '')
    .trim();
  if (!inner) return null;

  const segments = inner.split(/\s*[,;]\s*/);
  const nums: number[] = [];
  for (const seg of segments) {
    const dash = seg.match(/^(\d+)\s*[–-]\s*(\d+)$/);
    if (dash) {
      const start = Number(dash[1]);
      const end = Number(dash[2]);
      if (end >= start && end - start <= 10) {
        for (let n = start; n <= end; n++) nums.push(n);
      } else {
        nums.push(start, end);
      }
    } else if (/^\d+$/.test(seg)) {
      nums.push(Number(seg));
    } else {
      return null;
    }
  }
  return nums.length > 0 ? nums : null;
}

function renderCitationToken(token: string, sources: ChatSearchSource[] | undefined, keyPrefix: string): ReactNode {
  if (!sources || sources.length === 0) return token;
  const nums = expandCitationNumbers(token);
  if (!nums) return token;

  // Verify at least one referenced number maps to a valid external source
  const hasAnyValid = nums.some((n) => {
    const src = sources[n - 1];
    return Boolean(src && sanitizeExternalHref(src.url));
  });
  if (!hasAnyValid) return token;

  return (
    <span className="inline-flex flex-wrap items-center gap-1 mx-1 align-baseline">
      {nums.map((n, idx) => {
        const src = sources[n - 1];
        const safeHref = src ? sanitizeExternalHref(src.url) : null;
        if (!safeHref || !src) {
          return (
            <span key={`${keyPrefix}-${idx}`} className="text-[11px] font-mono text-neutral-500">
              [{n}]
            </span>
          );
        }
        const host = getSourceHost(safeHref);
        const faviconUrl = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32`;
        return (
          <a
            key={`${keyPrefix}-${idx}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            title={`${src.title} (${host})`}
            aria-label={`Quelle: ${src.title}`}
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/70 border border-sky-200 dark:border-sky-800/80 text-xs font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-600 hover:text-white dark:hover:bg-sky-500 dark:hover:text-white transition-colors no-underline cursor-pointer align-baseline"
          >
            <img
              src={faviconUrl}
              alt=""
              className="w-3 h-3 rounded-xs shrink-0 object-contain"
              onError={(e) => {
                (e.target as HTMLElement).style.display = 'none';
              }}
            />
            <span className="truncate max-w-[140px]">{host}</span>
          </a>
        );
      })}
    </span>
  );
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const { uiLang } = useUiLang();
  const isEn = uiLang === 'en';
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="my-3 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-950 text-neutral-100 overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-1.5 border-b border-neutral-800 bg-neutral-900/90 text-[11px] font-mono text-neutral-400">
        <span>{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-neutral-300 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span className="text-emerald-400">{isEn ? 'Copied' : 'Kopiert'}</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>{isEn ? 'Copy' : 'Kopieren'}</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[12.5px] leading-relaxed font-mono text-neutral-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(rawText: string, sources?: ChatSearchSource[]): ReactNode[] {
  // Strip stray HTML superscript wrappers models occasionally put around citations
  const text = rawText.replace(/<\/?sup>/gi, '');

  // Tokenize inline code, bold, italic, strikethrough, real markdown links, and numeric source citations
  const tokenRegex =
    /(`[^`\n]+`|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\*[^*\n]+?\*|\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|\/|#)[^)\s]+)\)|(?:\\)?\[\d+(?:\\)?\]\s*[–-]\s*(?:\\)?\[\d+(?:\\)?\]|(?:\\)?\[(?:(?:Quellen?|Sources?|Ref\.?)\s*:?\s*)?\d+(?:\s*[,;–-]\s*\d+)*(?:\\)?\]|【\d+(?:\s*[,;–-]\s*\d+)*】)/gi;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let keyCounter = 0;

  for (const match of text.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      nodes.push(<Fragment key={`t-${keyCounter++}`}>{text.slice(lastIndex, idx)}</Fragment>);
    }

    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`c-${keyCounter++}`}
          className="px-1.5 py-0.5 mx-0.5 rounded bg-neutral-100 dark:bg-neutral-800/90 border border-neutral-200/80 dark:border-neutral-700/80 font-mono text-[12.5px] text-neutral-900 dark:text-neutral-100"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(
        <strong key={`b-${keyCounter++}`} className="font-semibold text-neutral-950 dark:text-white">
          {renderInline(token.slice(2, -2), sources)}
        </strong>
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={`s-${keyCounter++}`} className="line-through text-neutral-500 dark:text-neutral-400">
          {renderInline(token.slice(2, -2), sources)}
        </del>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`i-${keyCounter++}`} className="italic">
          {renderInline(token.slice(1, -1), sources)}
        </em>
      );
    } else if (token.startsWith('[') && match[2] !== undefined && match[3] !== undefined) {
      const safeHref = sanitizeExternalHref(match[3]);
      if (safeHref) {
        nodes.push(
          <a
            key={`a-${keyCounter++}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4 text-neutral-950 dark:text-white hover:opacity-75 transition-opacity cursor-pointer"
          >
            {renderInline(match[2], sources)}
          </a>
        );
      } else {
        nodes.push(<Fragment key={`a-${keyCounter++}`}>{match[2]}</Fragment>);
      }
    } else if (token.startsWith('[') || token.startsWith('\\[') || token.startsWith('【')) {
      nodes.push(
        <Fragment key={`cit-${keyCounter++}`}>
          {renderCitationToken(token, sources, `cit-${keyCounter}`)}
        </Fragment>
      );
    }

    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`e-${keyCounter++}`}>{text.slice(lastIndex)}</Fragment>);
  }

  return nodes;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function renderBlocks(markdown: string, sources?: ChatSearchSource[]): ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const elements: ReactNode[] = [];
  let i = 0;
  let keyCounter = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block ```lang
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i++;
      }
      elements.push(<CodeBlock key={`cb-${keyCounter++}`} language={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      elements.push(<hr key={`hr-${keyCounter++}`} className="my-4 border-neutral-200 dark:border-neutral-800" />);
      i++;
      continue;
    }

    // Headings # .. ####
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2], sources);
      if (level === 1) {
        elements.push(
          <h1 key={`h-${keyCounter++}`} className="mt-4 mb-2 text-lg font-semibold text-neutral-950 dark:text-white">
            {content}
          </h1>
        );
      } else if (level === 2) {
        elements.push(
          <h2 key={`h-${keyCounter++}`} className="mt-4 mb-1.5 text-base font-semibold text-neutral-950 dark:text-white">
            {content}
          </h2>
        );
      } else {
        elements.push(
          <h3 key={`h-${keyCounter++}`} className="mt-3 mb-1 text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            {content}
          </h3>
        );
      }
      i++;
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableCells(lines[i]));
        i++;
      }
      elements.push(
        <div
          key={`tbl-${keyCounter++}`}
          className="my-3 overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800"
        >
          <table className="w-full border-collapse text-left text-[13px]">
            <thead className="bg-neutral-50 dark:bg-neutral-900/70 border-b border-neutral-200 dark:border-neutral-800">
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx} className="px-3 py-2 font-semibold text-neutral-900 dark:text-neutral-100">
                    {renderInline(h, sources)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-neutral-50/70 dark:hover:bg-neutral-900/30">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 text-neutral-700 dark:text-neutral-300 align-top">
                      {renderInline(row[cIdx] ?? '', sources)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      elements.push(
        <blockquote
          key={`bq-${keyCounter++}`}
          className="my-3 px-3.5 py-2.5 rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50/80 dark:bg-neutral-900/50 text-neutral-700 dark:text-neutral-300 text-sm space-y-1"
        >
          {quoteLines.map((ql, idx) => (
            <p key={idx}>{renderInline(ql, sources)}</p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: Array<{ checked: boolean | null; text: string }> = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '');
        const taskMatch = rawItem.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          items.push({ checked: taskMatch[1].toLowerCase() === 'x', text: taskMatch[2] });
        } else {
          items.push({ checked: null, text: rawItem });
        }
        i++;
      }
      elements.push(
        <ul key={`ul-${keyCounter++}`} className="my-2.5 pl-5 list-disc space-y-1 text-neutral-800 dark:text-neutral-200">
          {items.map((item, idx) => (
            <li key={idx} className={item.checked !== null ? 'list-none -ml-4 flex items-start gap-2' : ''}>
              {item.checked !== null && (
                <input
                  type="checkbox"
                  readOnly
                  checked={item.checked}
                  className="mt-1 rounded border-neutral-300 dark:border-neutral-700 accent-neutral-900 dark:accent-white"
                />
              )}
              <span>{renderInline(item.text, sources)}</span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      elements.push(
        <ol key={`ol-${keyCounter++}`} className="my-2.5 pl-5 list-decimal space-y-1 text-neutral-800 dark:text-neutral-200">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, sources)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (coalesce contiguous lines until blank or block opener)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    elements.push(
      <p key={`p-${keyCounter++}`} className="my-2 leading-relaxed text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap">
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl, sources)}
          </Fragment>
        ))}
      </p>
    );
  }

  return elements;
}

const CORRECTED_HEADING_REGEX =
  /^(?:#{1,4}\s*|\*\*\s*)?(Korrigierte Fassung|Korrigierter Text|Überarbeitete Fassung|Corrected Draft|Corrected Version|Revised Draft)(?:\s*\([^)\n]*\))?\s*:?\s*(?:\*\*)?$/i;

function splitCorrectedDraftSection(markdown: string): {
  analysis: string;
  correctedTitle: string;
  correctedBody: string;
} | null {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let insideFence = false;
  let splitIdx = -1;
  let matchedTitle = '';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```')) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence) continue;
    const m = trimmed.match(CORRECTED_HEADING_REGEX);
    if (m) {
      splitIdx = i;
      matchedTitle = m[1];
      break;
    }
  }

  if (splitIdx === -1) return null;

  // Trim trailing horizontal rules / blank lines from the research section above
  const beforeLines = lines.slice(0, splitIdx);
  while (
    beforeLines.length > 0 &&
    (beforeLines[beforeLines.length - 1].trim() === '' ||
      /^(-{3,}|\*{3,}|_{3,})$/.test(beforeLines[beforeLines.length - 1].trim()))
  ) {
    beforeLines.pop();
  }

  // Unwrap a single outer ``` fence inside the corrected draft if the model wrapped it
  let bodyText = lines.slice(splitIdx + 1).join('\n').trim();
  const singleFence = bodyText.match(/^```(?:markdown|md|txt|text)?\n([\s\S]*?)\n```$/i);
  if (singleFence) {
    bodyText = singleFence[1].trim();
  }

  return {
    analysis: beforeLines.join('\n').trim(),
    correctedTitle: matchedTitle,
    correctedBody: bodyText,
  };
}

export function ChatMarkdown({
  content,
  sources,
  isStreaming,
  onSendToEditor,
  onSendToTranslate,
}: {
  content: string;
  sources?: ChatSearchSource[];
  isStreaming?: boolean;
  onSendToEditor?: (text: string) => void;
  onSendToTranslate?: (text: string) => void;
}) {
  const { uiLang } = useUiLang();
  const isEn = uiLang === 'en';
  const [copiedDraft, setCopiedDraft] = useState(false);

  const split = splitCorrectedDraftSection(content);

  async function handleCopyDraft(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedDraft(true);
      setTimeout(() => setCopiedDraft(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  }

  if (!split) {
    return <div className="text-[14.5px] leading-relaxed break-words">{renderBlocks(content, sources)}</div>;
  }

  return (
    <div className="text-[14.5px] leading-relaxed break-words space-y-4">
      {split.analysis && <div>{renderBlocks(split.analysis, sources)}</div>}

      <div className="rounded-xl border border-neutral-300 dark:border-neutral-700 bg-neutral-50/90 dark:bg-[#0D131E] overflow-hidden shadow-xs">
        <div className="px-4 py-2.5 border-b border-neutral-200 dark:border-neutral-800 bg-white/90 dark:bg-[#080B10] flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
            <span>{split.correctedTitle}</span>
          </span>

          {!isStreaming && split.correctedBody && (
            <div className="flex flex-wrap items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
              <button
                type="button"
                onClick={() => void handleCopyDraft(split.correctedBody)}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] hover:border-neutral-900 dark:hover:border-neutral-200 hover:text-neutral-950 dark:hover:text-white transition-colors cursor-pointer"
              >
                {copiedDraft ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedDraft ? (isEn ? 'Copied' : 'Kopiert') : isEn ? 'Copy' : 'Kopieren'}</span>
              </button>

              {onSendToEditor && (
                <button
                  type="button"
                  onClick={() => onSendToEditor(split.correctedBody)}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] hover:border-neutral-900 dark:hover:border-neutral-200 hover:text-neutral-950 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <PenLine className="w-3 h-3" />
                  <span>{isEn ? 'Open in Editor' : 'In Editor'}</span>
                </button>
              )}

              {onSendToTranslate && (
                <button
                  type="button"
                  onClick={() => onSendToTranslate(split.correctedBody)}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] hover:border-neutral-900 dark:hover:border-neutral-200 hover:text-neutral-950 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <Languages className="w-3 h-3" />
                  <span>{isEn ? 'Translate' : 'Übersetzen'}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="px-4 py-3.5 text-neutral-900 dark:text-neutral-100">
          {split.correctedBody ? (
            renderBlocks(split.correctedBody, sources)
          ) : (
            <p className="text-xs text-neutral-400 italic">…</p>
          )}
        </div>
      </div>
    </div>
  );
}
