import { useMemo, useState } from 'react';
import { DocumentTools, type DocumentProps } from './DocumentTools';
import { computeWordDiff } from '../lib/diff';

export interface DraftSuggestion {
  sessionId: string;
  original: string;
  start: number;
  end: number;
  replacement: string;
}

interface Props extends DocumentProps {
  english: boolean;
  text: string;
  onOpenEditor: () => void;
  onChange: (text: string) => void;
  onSelect: (range: { start: number; end: number; text: string }) => void;
  hasSelection: boolean;
  edit: boolean;
  onEdit: (enabled: boolean) => void;
  suggestion: DraftSuggestion | null;
  dismiss: () => void;
}

export function ChatDraftPanel({ english, text, onOpenEditor, onChange, onSelect, hasSelection, edit, onEdit, suggestion, dismiss, ...tools }: Props) {
  const [backup, setBackup] = useState<string | null>(null);
  function apply(value: string) {
    setBackup(text);
    onChange(value);
    onEdit(false);
    dismiss();
  }
  const diff = useMemo(() => suggestion && computeWordDiff(
    suggestion.original.slice(suggestion.start, suggestion.end), suggestion.replacement
  ), [suggestion]);
  const stale = suggestion && text !== suggestion.original;
  return (
    <aside className="flex flex-col gap-2 min-h-0 p-3 border-t md:border-t-0 md:border-l border-neutral-300 dark:border-neutral-700 h-[36%] md:h-full md:w-[40%] overflow-y-auto">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="chat-editor-draft" className="text-sm font-semibold">{english ? 'Editor draft' : 'Entwurf im Schreibeditor'}</label>
        <button type="button" onClick={onOpenEditor} className="rounded border px-2 py-1 text-xs">
          {english ? 'Open draft in editor' : 'Entwurf im Editor öffnen'}
        </button>
      </div>
      <DocumentTools {...tools} english={english} text={text} apply={apply}/>
      {backup !== null && <button type="button" className="self-start text-xs underline" onClick={() => apply(backup)}>
        {english ? 'Restore previous text' : 'Vorherigen Text wiederherstellen'}
      </button>}
      <textarea id="chat-editor-draft" value={text}
        onChange={event => onChange(event.target.value)}
        onSelect={event => {
          const el = event.currentTarget;
          onSelect({ start: el.selectionStart, end: el.selectionEnd, text: el.value });
        }}
        placeholder={english ? 'Paste a draft or write here…' : 'Entwurf einfügen oder hier schreiben …'}
        className="flex-1 min-h-16 w-full resize-none rounded-md border border-neutral-300 dark:border-neutral-700 bg-transparent p-3 text-sm leading-relaxed"
      />
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={hasSelection && edit} disabled={!hasSelection} onChange={event => onEdit(event.target.checked)} />
        {english ? 'Suggest a revision for the selected passage' : 'Änderung für die markierte Passage vorschlagen'}
      </label>
      {hasSelection && <button type="button" onClick={tools.comment} className="self-start rounded border px-2 py-1 text-xs">
        {english ? 'Discuss selection' : 'Markierung kommentieren'}
      </button>}
      {suggestion && diff && (
        <section className="space-y-2 text-sm" aria-label={english ? 'Suggested change' : 'Änderungsvorschlag'}>
          <div className="max-h-40 overflow-auto whitespace-pre-wrap rounded border p-2">
            {diff.tokens.map((token, i) => token.type === 'add'
              ? <ins key={i} className="bg-emerald-100 text-emerald-950">{token.value}</ins>
              : token.type === 'remove' ? <del key={i} className="bg-rose-100 text-rose-950">{token.value}</del> : token.value)}
          </div>
          {stale && <p role="status">{english ? 'The draft has changed. Request a fresh suggestion.' : 'Der Entwurf wurde geändert. Bitte einen neuen Vorschlag anfordern.'}</p>}
          <div className="flex gap-2">
            <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={Boolean(stale)} onClick={() => {
              if (text !== suggestion.original) return;
              apply(text.slice(0, suggestion.start) + suggestion.replacement + text.slice(suggestion.end));
            }}>{english ? 'Accept' : 'Annehmen'}</button>
            <button type="button" className="rounded border px-2 py-1" onClick={dismiss}>{english ? 'Discard' : 'Verwerfen'}</button>
          </div>
        </section>
      )}
    </aside>
  );
}
