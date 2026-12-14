import { useEffect, useMemo, useState } from 'react';
import { correctionSections, type documentHistory } from '../lib/fullCorrection';
import { acceptChanges, changesBetween } from '../lib/documentChanges';

export interface DocumentProps {
  document: ReturnType<typeof documentHistory>;
  busy: boolean;
  save: (role: 'saved' | 'decision', text: string) => void;
  comment: () => void;
}
const button = 'rounded-md border px-2 py-1 text-xs disabled:opacity-40 hover:bg-neutral-100 dark:hover:bg-neutral-800';

function Comparison({ en, before, after, apply }: {
  en: boolean; before: string; after: string; apply: (text: string) => void;
}) {
  const parts = useMemo(() => changesBetween(before, after), [before, after]);
  const [picked, setPicked] = useState(new Set<number>());
  useEffect(() => setPicked(new Set()), [before, after]);
  if (before === after) return <p>{en ? 'Already in the editor.' : 'Diese Fassung steht im Editor.'}</p>;
  return <>
    <div className="whitespace-pre-wrap max-h-60 overflow-auto border rounded-md p-2 leading-6">
      {parts.map((p, i) => !p.changed ? p.before :
        <label key={i} className="cursor-pointer rounded border border-neutral-300 dark:border-neutral-700">
          <input type="checkbox" className="mx-1 align-middle" checked={picked.has(i)}
            aria-label={(en ? 'Change ' : 'Änderung ') + (i + 1)}
            onChange={() => { const next = new Set(picked); if (!next.delete(i)) next.add(i); setPicked(next); }}/>
          {p.before && <del className="bg-rose-100 text-rose-950">{p.before}</del>}
          {p.after && <ins className="bg-emerald-100 text-emerald-950">{p.after}</ins>}
        </label>)}
    </div>
    <div className="flex flex-wrap gap-1">
      <button type="button" className={button} disabled={!picked.size} onClick={() => apply(acceptChanges(parts, picked))}>
        {en ? 'Apply selected' : 'Auswahl übernehmen'} ({picked.size})
      </button>
      <button type="button" className={button} onClick={() => apply(after)}>{en ? 'Use entire version' : 'Ganze Fassung übernehmen'}</button>
    </div>
  </>;
}

export function DocumentTools({ document: doc, english: en, text, apply, save, busy }: DocumentProps & {
  english: boolean; text: string; apply: (value: string) => void;
}) {
  const [target, setTarget] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [tab, setTab] = useState('');
  const versions = [doc.original, ...doc.revisions];
  const index = target != null && versions[target] ? target : versions.length - 1;
  const reviewed = useMemo(() => correctionSections(doc.reviewed).sections, [doc.reviewed]);
  const toggle = (id: string) => setTab(tab === id ? '' : id);
  return <section className="space-y-2 text-xs">
    <div className="flex flex-wrap gap-1">
      <button className={button} type="button" aria-expanded={tab === 'versions'} onClick={() => toggle('versions')}>
        {en ? 'Versions' : 'Fassungen'} ({versions.filter(Boolean).length})
      </button>
      <button className={button} type="button" aria-expanded={tab === 'sources'} onClick={() => toggle('sources')}>
        {en ? 'Findings' : 'Befunde'} ({doc.findingSources.length})
      </button>
      <button className={button} type="button" aria-expanded={tab === 'notes'} onClick={() => toggle('notes')}>
        {en ? 'Decisions' : 'Entscheidungen'} ({doc.decisions.length})
      </button>
      <button type="button" className={button} disabled={busy || !text.trim() || text === doc.current}
        onClick={() => { save('saved', text); setTarget(null); setTab('versions'); }}>
        {en ? 'Save version in chat' : 'Im Chat speichern'}
      </button>
    </div>
    {tab === 'versions' && (versions.some(Boolean) ? <>
      <label className="flex items-center gap-2">{en ? 'Compare editor with' : 'Editor vergleichen mit'}
        <select className="flex-1 rounded border p-1 bg-white dark:bg-neutral-950" value={index} onChange={e => setTarget(Number(e.target.value))}>
          {versions.map((v, i) => v && <option key={i} value={i}>
            {i ? (en ? 'Version ' : 'Fassung ') + i : 'Original'} · {v.length} {en ? 'characters' : 'Zeichen'}
          </option>)}
        </select>
      </label>
      <Comparison key={index} en={en} before={text} after={versions[index]} apply={apply}/>
    </> : <p>{en ? 'Save your first draft in this chat.' : 'Speichere die erste Fassung in diesem Chat.'}</p>)}
    {tab === 'notes' && <>
      {doc.decisions.map((value, i) => <p key={i} className="border-l-2 pl-2">{value}</p>)}
      <textarea className="w-full rounded border bg-transparent p-2" maxLength={500} value={note} onChange={e => setNote(e.target.value)}
        placeholder={en ? 'Decision for this article only…' : 'Entscheidung nur für diesen Beitrag …'}/>
      <button type="button" className={button} disabled={busy || !note.trim()} onClick={() => { save('decision', note); setNote(''); }}>
        {en ? 'Save decision' : 'Entscheidung speichern'}
      </button>
    </>}
    {tab === 'sources' && <div className="max-h-64 overflow-auto space-y-2">
      {!doc.findings && <p>{en ? 'No findings yet.' : 'Noch keine Befunde vorhanden.'}</p>}
      {doc.reviewed && text !== doc.reviewed && <p className="font-medium">{en ? 'Showing the reviewed version. Editor text differs.' : 'Geprüfte Fassung. Der Editorinhalt weicht ab.'}</p>}
      {doc.findings.split('\n').map((line, i) => {
        const id = Number(line.match(/§(\d+)/)?.[1]);
        const section = reviewed[id - 1];
        return line && <div key={i} className="space-y-1">
          {section && <blockquote className="border-l-2 pl-2 text-neutral-500">{section.text}</blockquote>}
          <p>{line.replace(/^\s*(?:## |-\s*)|\*\*/g, '')}</p>
          {[...line.matchAll(/\[(\d+)\]/g)].map(([ref, n], j) => {
            const source = doc.findingSources[Number(n) - 1];
            return source && /^https?:\/\//i.test(source.url) && <details key={j}>
              <summary className="cursor-pointer underline">{ref} {source.title}</summary>
              <p>{source.snippet}</p>
              <a className="underline" target="_blank" rel="noopener noreferrer" href={source.url}>{en ? 'Open source' : 'Quelle öffnen'}</a>
            </details>;
          })}
        </div>;
      })}
    </div>}
  </section>;
}
