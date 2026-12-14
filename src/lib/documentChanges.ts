import { computeWordDiff } from './diff.ts';

export function changesBetween(before: string, after: string) {
  const parts: Array<{ before: string; after: string; changed: boolean }> = [];
  function diff(a: string, b: string) {
    for (const token of computeWordDiff(a, b).tokens) {
      const changed = token.type !== 'equal';
      if (parts.at(-1)?.changed !== changed) parts.push({ before: '', after: '', changed });
      const part = parts.at(-1)!;
      if (token.type !== 'add') part.before += token.value;
      if (token.type !== 'remove') part.after += token.value;
    }
  }
  const left = before.split(/(?<=\n)/);
  const right = after.split(/(?<=\n)/);
  if (left.length === right.length) left.forEach((value, i) => diff(value, right[i]));
  else diff(before, after);
  return parts;
}

export function acceptChanges(parts: ReturnType<typeof changesBetween>, selected: Set<number>) {
  return parts.map((p, index) => selected.has(index) ? p.after : p.before).join('');
}
