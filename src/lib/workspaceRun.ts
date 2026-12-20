import { useEffect, useRef, useState } from 'react';

// Lives above the tab switch, alongside the source and result text.
export function useWorkspaceRun(defaultInstant: boolean, inputs: unknown[]) {
  const [instant, setInstant] = useState<boolean>();
  const [completed, setCompleted] = useState<string>();
  const revision = JSON.stringify(inputs);
  return {
    instantMode: instant ?? defaultInstant,
    setInstantMode: setInstant,
    revision,
    current: completed === revision,
    setCompleted,
  };
}

export type WorkspaceRun = ReturnType<typeof useWorkspaceRun>;

// Completion, failure and retry notices belong to one visible result only.
export function useHistorySave(run: WorkspaceRun, output: string) {
  const request = useRef(0);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

  useEffect(() => {
    setState('idle');
    return () => { request.current++; };
  }, [run.revision, output]);

  async function save(write: () => Promise<void>) {
    if (!run.current || state === 'saving' || !output.trim()) return;
    const id = ++request.current;
    setState('saving');
    try {
      await write();
      if (id !== request.current) return;
      setState('saved');
      setTimeout(() => { if (id === request.current) setState('idle'); }, 1800);
    } catch {
      if (id === request.current) setState('failed');
    }
  }

  return { save, savedFlag: state === 'saved', saving: state === 'saving', saveFailed: state === 'failed' };
}
