import { useRef, useState } from 'react';
import { BookOpen, X } from 'lucide-react';

const fields = [
  ['style', 'Stil und Ton', 'Voice and tone'],
  ['use', 'Bevorzugte Formulierungen', 'Preferred wording'],
  ['avoid', 'Unerwünschte Floskeln', 'Phrases to avoid'],
  ['standards', 'Redaktionelle Standards', 'Editorial standards'],
  ['sources', 'Quellen bevorzugen oder meiden', 'Source preferences'],
  ['projects', 'Themen und Projekte', 'Themes and projects'],
] as const;
type Field = typeof fields[number][0];
type Memory = { revision?: string; enabled: boolean; entries: Partial<Record<Field, string>> };
const empty: Memory = { enabled: false, entries: {} };

export function memoryKey(account: string) {
  return 'uxz_editorial_v1_' + account;
}

export function useEditorialMemory(account: string) {
  const [memory, setMemory] = useState<Memory>(() => {
    try {
      const item = JSON.parse(localStorage.getItem(memoryKey(account)) || 'null');
      if (item?.entries && fields.every(([key]) => item.entries[key] == null || typeof item.entries[key] === 'string')) return item;
    } catch { /* Storage can be unavailable. */ }
    return empty;
  });
  const active = memory.enabled === true;
  const prompt = active ? fields.flatMap(([key, , name]) => {
    const value = memory.entries[key]?.trim();
    return value ? [name + ' · ' + value] : [];
  }).join('\n') : '';
  return { memory, prompt, revision: active ? memory.revision : undefined, sourcePreferences: active ? memory.entries.sources : undefined,
    save: (next: Memory) => {
      if (next === empty) localStorage.removeItem(memoryKey(account));
      else {
        next = { ...next, revision: crypto.randomUUID() };
        localStorage.setItem(memoryKey(account), JSON.stringify(next));
      }
      setMemory(next);
    } };
}

export function EditorialMemory({ english: en, state }: { english: boolean; state: ReturnType<typeof useEditorialMemory> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [working, setWorking] = useState(state.memory);
  const [error, setError] = useState(false);
  const title = en ? 'Editorial memory' : 'Redaktionsgedächtnis';
  function commit(value: Memory) {
    try {
      state.save(value);
      setWorking(value);
      dialog.current?.close();
    } catch { setError(true); }
  }
  return <>
    <button type="button" className="flex items-center gap-1 h-8 px-2 border rounded-md text-xs" title={title} aria-label={title}
      onClick={() => { setError(false); setWorking(state.memory); dialog.current?.showModal(); }}>
      <BookOpen className="w-4 h-4" /><span className="hidden lg:inline">{en ? 'Memory' : 'Gedächtnis'}</span>
      {state.memory.enabled && <span className="rounded-full bg-emerald-500 size-2" />}
    </button>
    <dialog ref={dialog} aria-label={title} className="m-auto w-[min(94vw,36rem)] rounded-xl bg-white dark:bg-neutral-950 dark:text-white shadow-xl backdrop:bg-black/40">
      <form className="p-5 space-y-3 text-sm" onSubmit={event => { event.preventDefault(); commit(working); }}>
        <div className="flex justify-between items-center">
          <h2 className="font-semibold text-lg">{title}</h2>
          <button type="button" aria-label={en ? 'Close' : 'Schließen'} onClick={() => dialog.current?.close()}><X size={18}/></button>
        </div>
        <p className="text-xs leading-relaxed">{en
          ? 'Only entries you save here are stored in this browser. When active, they accompany chat and editing requests to your model. Source preferences may influence web queries. Avoid confidential data.'
          : 'Nur deine Einträge werden in diesem Browser gespeichert. Bei aktiver Nutzung erhält das Modell sie für Chat und Korrekturen. Quellenwünsche können Suchanfragen beeinflussen. Bitte keine vertraulichen Daten eintragen.'}</p>
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={working.enabled} onChange={e => setWorking({ ...working, enabled: e.target.checked })}/>
          {en ? 'Use in all chats' : 'In allen Chats verwenden'}
        </label>
        {fields.map(([key, de, english]) => <label key={key} className="block text-xs">
          {en ? english : de}
          <textarea rows={2} maxLength={400} value={working.entries[key] ?? ''}
            onChange={e => setWorking({ ...working, entries: { ...working.entries, [key]: e.target.value } })}
            className="mt-1 block w-full border rounded-md bg-transparent p-2 text-sm" />
        </label>)}
        {error && <p role="alert">{en ? 'Storage unavailable' : 'Browserspeicher nicht verfügbar'}</p>}
        <div className="flex items-center gap-3 justify-end">
          <button type="button" className="mr-auto text-rose-600" onClick={() => {
            if (window.confirm(en ? 'Delete all memory entries?' : 'Alle Einträge im Gedächtnis löschen?')) commit(empty);
          }}>{en ? 'Delete all' : 'Alle löschen'}</button>
          <button type="button" onClick={() => dialog.current?.close()}>{en ? 'Cancel' : 'Abbrechen'}</button>
          <button type="submit" className="bg-neutral-900 text-white dark:bg-white dark:text-black rounded-md px-3 py-2">{en ? 'Save' : 'Speichern'}</button>
        </div>
      </form>
    </dialog>
  </>;
}
