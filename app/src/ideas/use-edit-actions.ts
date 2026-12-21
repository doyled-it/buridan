// The edit form's two actions that write on their own (ideas-screens design 6.4): "Delete idea" and
// "Change kind". Both go through the form's one write slot, so a second tap while one runs does
// nothing (Q3). Delete asks nothing and offers Undo (Q4). Change kind makes a new idea and deletes the
// old one (core: kind is immutable), so a failure after the new idea may exist never retries by
// itself: the person is told a second copy may exist and the action is taken away.
//
// Privacy: the person's own reaction is the only one read (through reactionView); it travels to the
// new idea and nowhere else.

import { useState } from 'react';
import { reactionView } from '@buridan/core';
import type { FieldValue, IdeaView, Kind } from '@buridan/core';
import { useToast } from '../ui/ToastHost';
import { COPY, deletedToast } from './copy';
import { KIND_LABEL } from './display';
import { displayedValue, NEW_LABEL_PREFIX, validateForm, visibleFields } from './form-model';
import type { FormState } from './form-model';
import { useCapabilities } from './capabilities';
import { useSnapshot } from './session';
import type { IdeaForm } from './use-idea-form';
import { changeKind, deleteIdea, restoreIdea, undoChangeKind } from './write-flow';

const KINDS: readonly Kind[] = ['eat', 'do', 'watch', 'chore'];

export interface EditActions {
  remove(): void;
  /** The kinds the idea can become: every kind but its own. */
  otherKinds: readonly Kind[];
  panelOpen: boolean;
  openPanel(): void;
  closePanel(): void;
  chosen: Kind | null;
  choose(kind: Kind): void;
  confirm(): void;
  /** True once a failed change may have left a second copy: the action is gone, not retried. */
  locked: boolean;
}

// The idea as the form shows it now, so a rename typed but not saved travels with the kind change
// instead of being dropped. A label that is only a placeholder for a label not created yet is left
// out (the picker is not built; nothing creates it here).
function viewFromForm(view: IdeaView, s: FormState): IdeaView {
  const text = (v: FieldValue): FieldValue => (typeof v === 'string' && v.trim() === '' ? null : v);
  const fields: Record<string, FieldValue> = { ...view.fields };
  fields['name'] = s.name.trim();
  fields['link'] = text(s.link.trim());
  fields['notes'] = s.notes.trim() === '' ? null : s.notes;
  for (const f of visibleFields(s)) {
    if (!s.touched.has(f)) continue;
    const v = displayedValue(s, f);
    fields[f] = typeof v === 'string' ? text(v.trim()) : v;
  }
  return { ...view, fields, labels: s.labels.filter((id) => !id.startsWith(NEW_LABEL_PREFIX)) };
}

export function useEditActions(form: IdeaForm, view: IdeaView): EditActions {
  const toast = useToast();
  const snapshot = useSnapshot();
  const { canDelete } = useCapabilities();
  const { run } = form;
  const [panelOpen, setPanelOpen] = useState(false);
  const [chosen, setChosen] = useState<Kind | null>(null);
  const [locked, setLocked] = useState(false);

  const remove = (): void => {
    if (form.readOnly || !canDelete || !run.begin()) return;
    const name = String(view.fields['name'] ?? '');
    const { session } = run;
    void deleteIdea(session, view.id).then(
      (out) => {
        if (out.kind !== 'ok' && out.kind !== 'maybe_saved') {
          run.release();
          run.explain(out);
          return;
        }
        run.finish();
        toast.show({
          message: deletedToast(name),
          actionLabel: COPY.undo,
          onAction: () => {
            void restoreIdea(session, view.id).then((back) => {
              if (back.kind !== 'ok' && back.kind !== 'maybe_saved') {
                toast.show({ message: COPY.saveFailed });
              }
            });
          },
        });
      },
      () => {
        run.release();
        run.setMessage(COPY.saveFailed);
      },
    );
  };

  const confirm = (): void => {
    if (chosen === null || locked || form.readOnly || !canDelete || run.inFlight.current) return;
    if (!validateForm(form.state).ok) {
      run.showErrors();
      run.setMessage(COPY.extra.fixFields);
      return;
    }
    if (!run.begin()) return;
    const { session } = run;
    const kind = chosen;
    const source = form.dirty ? viewFromForm(view, form.state) : view;
    const name = String(source.fields['name'] ?? '');
    const mine = reactionView(session.snapshot().model, view.id, snapshot.slot).mine;
    void changeKind(session, source, kind, mine).then(
      (result) => {
        if (result.status === 'changed') {
          run.finish();
          toast.show({
            message: COPY.extra.kindChanged(name, KIND_LABEL[kind]),
            actionLabel: COPY.undo,
            onAction: () => {
              void undoChangeKind(session, view.id, result.newId).then((out) => {
                if (out.kind !== 'ok' && out.kind !== 'maybe_saved') {
                  toast.show({ message: COPY.saveFailed });
                }
              });
            },
          });
          return;
        }
        run.release();
        if (result.newId !== undefined) {
          // The new idea exists or may exist and the old one is still there. Doing it again would
          // make a third copy, so the action goes and the person decides what to delete.
          setLocked(true);
          setPanelOpen(false);
          run.setMessage(COPY.extra.secondCopy);
          return;
        }
        if (result.reason === 'read_only') run.markReadOnly();
        else if (result.reason === 'payload_too_large') {
          run.setMessage(
            source.fields['notes'] != null ? COPY.extra.notesTooLong : COPY.extra.nameTooLong,
          );
        } else run.setMessage(COPY.saveFailed);
      },
      () => {
        run.release();
        // A thrown error says nothing about whether the new idea was written.
        setLocked(true);
        setPanelOpen(false);
        run.setMessage(COPY.extra.secondCopy);
      },
    );
  };

  return {
    remove,
    otherKinds: KINDS.filter((k) => k !== view.kind),
    panelOpen,
    openPanel: () => setPanelOpen(true),
    closePanel: () => {
      setPanelOpen(false);
      setChosen(null);
    },
    chosen,
    choose: setChosen,
    confirm,
    locked,
  };
}
