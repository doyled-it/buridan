// What the add and edit form holds, kept above the route so a draft survives the route being
// remounted (the app backgrounded, the sheet rebuilt) and a failed first save can be put back
// (ideas-screens design 6.4, "Never lose input"). In memory only: nothing here touches the disk.
//
// Keys: 'new' for the add form, the idea id for an edit form.

import { isFieldName, isKind } from '@buridan/core';
import type { FieldName, FieldValue, Kind } from '@buridan/core';
import { formReducer, initialCreate } from './form-model';
import type { FormState } from './form-model';

const drafts = new Map<string, FormState>();

export const NEW_DRAFT_KEY = 'new';

export function getDraft(key: string): FormState | undefined {
  return drafts.get(key);
}

export function setDraft(key: string, state: FormState): void {
  drafts.set(key, state);
}

export function clearDraft(key: string): void {
  drafts.delete(key);
}

// -- the text kept for "Add again" ----------------------------------------------------------------

// A pending save keeps one string for the form to take back (see pending-saves.ts). It carries the
// whole add form, not only the name, so the notes, link, kind and touched fields come back too. A
// control character starts it: the name rules reject control characters, so no name can start with
// it, and a plain name (older callers, tests) is still read as a name.
const RETRY_MARK = '\u0001buridan-draft:';

interface RetryData {
  name: string;
  kind: Kind;
  kindChosen: boolean;
  fields: [FieldName, FieldValue][];
  link: string;
  notes: string;
  labels: string[];
}

/** The text a pending save keeps so "Add again" can rebuild this form. */
export function encodeRetry(s: FormState): string {
  const data: RetryData = {
    name: s.name,
    kind: s.kind,
    kindChosen: s.kindSource === 'user',
    fields: [...s.touched].map((f): [FieldName, FieldValue] => [f, s.values[f] ?? null]),
    link: s.link,
    notes: s.notes,
    labels: [...s.labels],
  };
  return `${RETRY_MARK}${JSON.stringify(data)}`;
}

function parseRetry(text: string): RetryData | null {
  try {
    const raw: unknown = JSON.parse(text.slice(RETRY_MARK.length));
    if (typeof raw !== 'object' || raw === null) return null;
    const o = raw as Record<string, unknown>;
    const fields: [FieldName, FieldValue][] = [];
    if (Array.isArray(o['fields'])) {
      for (const entry of o['fields'] as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const [f, v] = entry as [unknown, unknown];
        if (typeof f === 'string' && isFieldName(f) && (typeof v === 'string' || v === null)) {
          fields.push([f, v]);
        }
      }
    }
    const strings = (v: unknown): string[] =>
      Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    return {
      name: typeof o['name'] === 'string' ? o['name'] : '',
      kind: isKind(o['kind']) ? o['kind'] : 'eat',
      kindChosen: o['kindChosen'] === true,
      fields,
      link: typeof o['link'] === 'string' ? o['link'] : '',
      notes: typeof o['notes'] === 'string' ? o['notes'] : '',
      labels: strings(o['labels']),
    };
  } catch {
    return null;
  }
}

/** The add form for text taken back from a pending save (see `encodeRetry`), or a plain name. */
export function stateFromRetry(
  text: string,
  p: { filterKind: Kind | null; lastKind: Kind | null },
): FormState {
  if (!text.startsWith(RETRY_MARK)) return initialCreate({ ...p, initialName: text });
  const data = parseRetry(text);
  if (data === null) return initialCreate(p);
  let s = initialCreate({ ...p, initialName: data.name });
  // A kind the name does not give (a filter chip, the last kind) is kept as chosen, so it survives.
  if (data.kindChosen || data.kind !== s.kind)
    s = formReducer(s, { type: 'kind', kind: data.kind });
  for (const [field, value] of data.fields) s = formReducer(s, { type: 'field', field, value });
  s = formReducer(s, { type: 'link', value: data.link });
  s = formReducer(s, { type: 'notes', value: data.notes });
  return formReducer(s, { type: 'labels', ids: data.labels });
}
