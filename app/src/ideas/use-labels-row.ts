// The labels row of the idea form: the words for the labels the idea carries, the button that opens
// the labels sheet in attach mode, and the way the sheet's choices come back. The form hands its
// current label ids to `labelPick` before it pushes `/labels?mode=attach`; every change the sheet
// makes lands in the form state through `formReducer`'s `labels` action. A new label made in the sheet
// is a `new:<name>` entry, so nothing is written until Save (write-flow creates it). Focus returns to
// the Edit labels button when the sheet closes (Q6).

import { useCallback, useEffect, useMemo, useRef, type Ref } from 'react';
import { AccessibilityInfo, findNodeHandle, type HostInstance } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { listLabels } from '@buridan/core';
import { COPY } from './copy';
import { NEW_LABEL_PREFIX } from './form-model';
import { labelPick } from './label-pick';
import { useSnapshot } from './session';
import type { IdeaForm } from './use-idea-form';

export interface LabelsRowProps {
  labelsSummary: string;
  onOpenLabels: () => void;
  labelsButtonRef: Ref<HostInstance>;
  labelsDisabled: boolean;
}

export function useLabelsRow(form: IdeaForm): LabelsRowProps {
  const router = useRouter();
  const { model, version } = useSnapshot();
  const { draftKey, dispatch } = form;
  const ids = form.state.labels;
  const buttonRef = useRef<HostInstance>(null);
  const opened = useRef(false);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  // The sheet's choices come back into the form, only while this form is the one that asked.
  useEffect(
    () =>
      labelPick.subscribe(() => {
        if (labelPick.owner() !== draftKey) return;
        const next = [...labelPick.get()];
        const now = idsRef.current;
        if (next.length === now.length && next.every((id, i) => id === now[i])) return;
        dispatch({ type: 'labels', ids: next });
      }),
    [draftKey, dispatch],
  );

  useFocusEffect(
    useCallback(() => {
      if (!opened.current) return;
      opened.current = false;
      const handle = findNodeHandle(buttonRef.current);
      if (typeof handle === 'number') AccessibilityInfo.setAccessibilityFocus(handle);
    }, []),
  );

  const labelsSummary = useMemo(() => {
    const names = new Map(listLabels(model).map((l) => [l.id, l.name]));
    const words: string[] = [];
    for (const id of ids) {
      const name = id.startsWith(NEW_LABEL_PREFIX)
        ? id.slice(NEW_LABEL_PREFIX.length)
        : names.get(id);
      if (name !== undefined) words.push(name);
    }
    return words.length > 0 ? words.join(', ') : COPY.extra.noLabels;
  }, [ids, model, version]);

  return {
    labelsSummary,
    onOpenLabels: () => {
      labelPick.begin(draftKey, idsRef.current);
      opened.current = true;
      router.push('/labels?mode=attach');
    },
    labelsButtonRef: buttonRef,
    labelsDisabled: form.readOnly,
  };
}
