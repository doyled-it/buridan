// What both form routes share (ideas-screens design 6.4): the form state, its draft, Save with its
// results, the discard guard and the read-only rules. The routes draw; this decides.
//
// Never lose input (Q3): the state lives in a module draft store, so a remount keeps it; a failed save
// leaves the form open with every field as typed; a first idea whose save may not have landed goes to
// the pending saves with the whole form, so "Add again" can put it back.
//
// Privacy: nothing here reads a reaction, and nothing logs. No timers: the only clock is the toast.

import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
} from 'react';
import { Alert, BackHandler } from 'react-native';
import { useFocusEffect, usePreventRemove, useRouter } from 'expo-router';
import { useToast } from '../ui/ToastHost';
import { useCapabilities } from './capabilities';
import { addedToast, COPY } from './copy';
import { clearDraft, encodeRetry, getDraft, setDraft } from './draft-store';
import { formReducer, isDirty, toSavePlan, validateForm } from './form-model';
import type { FormAction, FormErrors, FormState } from './form-model';
import { pendingSaves } from './pending-saves';
import { useIdeasSession } from './session';
import type { IdeasSession, WriteOutcome } from './session';
import { deleteIdea, saveIdea } from './write-flow';
import type { SaveResult } from './write-flow';

type SaveFailure = Extract<SaveResult, { status: 'failed' }>;

export interface IdeaForm {
  /** The key the draft is stored under: 'new', or the idea id of an edit. */
  draftKey: string;
  state: FormState;
  dispatch: Dispatch<FormAction>;
  /** What to show next to each field: the checks once the person has tried to save, and a field a write named. */
  errors: FormErrors;
  dirty: boolean;
  /** A write is running (or has finished and the form is closing). */
  busy: boolean;
  /** The line under the fields: why the last attempt did not go through. */
  message: string | null;
  /** The session cannot write (read-only copy, ended space), now or as the last write answered. */
  readOnly: boolean;
  saveDisabled: boolean;
  /** The Save button's press. */
  save(): void;
  /** What a press on the disabled Save does: names the field that is missing. */
  saveBlocked(): void;
  /** Close button and back: closes a clean form at once, asks first when there is something to lose. */
  close(): void;
  /** For the edit actions that write on their own (delete, change kind). */
  run: {
    session: IdeasSession;
    /** Takes the one write slot; false when a write already holds it. */
    begin(): boolean;
    release(): void;
    /** Closes the form for good: the draft is dropped. */
    finish(): void;
    setMessage(text: string | null): void;
    markReadOnly(): void;
    /** Shows every check on the form (for an action that needs a valid form). */
    showErrors(): void;
    /** A write outcome that is not ok as the line to show; marks the session read-only on read_only. */
    explain(out: Exclude<WriteOutcome, { kind: 'ok' }>): void;
    inFlight: MutableRefObject<boolean>;
  };
}

/**
 * @param key 'new' for the add form, the idea id for an edit.
 * @param init Builds the first state when there is no draft. It may take a stashed "Add again" text, so
 *   it runs at most once per draft (the result is stored at once).
 */
export function useIdeaForm(key: string, init: () => FormState): IdeaForm {
  const session = useIdeasSession();
  const caps = useCapabilities();
  const router = useRouter();
  const toast = useToast();

  const [state, rawDispatch] = useReducer(formReducer, key, (k) => {
    const stored = getDraft(k);
    if (stored !== undefined) return stored;
    const first = init();
    if (isDirty(first)) setDraft(k, first);
    return first;
  });
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FormErrors>({});
  const [readOnlyHit, setReadOnlyHit] = useState(false);
  const inFlight = useRef(false);
  const closed = useRef(false);

  const dirty = isDirty(state);
  // The add form needs canAdd and the edit form canEdit; today both follow the same session state.
  const mayWrite = state.mode === 'edit' ? caps.canEdit : caps.canAdd;
  const readOnly = !mayWrite || readOnlyHit;

  // Latest values for the callbacks that outlive a render (the back button, the toast actions).
  const latest = useRef({ router, toast });
  latest.current = { router, toast };
  const stateRef = useRef(state);
  stateRef.current = state;

  // The draft follows the state, so a remount (the app backgrounded, the sheet rebuilt) finds it.
  useEffect(() => {
    if (closed.current) return;
    if (isDirty(state)) setDraft(key, state);
    else clearDraft(key);
  }, [state, key]);

  // iOS: a dirty sheet (or one with a write running) holds against the swipe down. The native dismiss is
  // cancelled and the navigator calls back, and the callback asks the same discard question as Close
  // and the Android back button, instead of the sheet silently refusing. `leaving` lifts the hold once
  // the user has chosen to go (Discard, or a save that finished), or the navigator would stop the
  // `router.back()` too. Android's card gets the same hold, harmlessly: its back button is handled below.
  const [leaving, setLeaving] = useState(false);
  const onPrevented = useRef<() => void>(() => undefined);
  const disablePrevention = usePreventRemove((dirty || busy) && !leaving, () =>
    onPrevented.current(),
  );
  const leave = useRef(disablePrevention);
  leave.current = disablePrevention;

  const begin = useCallback((): boolean => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    return true;
  }, []);
  const release = useCallback((): void => {
    inFlight.current = false;
    setBusy(false);
  }, []);
  const finish = useCallback((): void => {
    closed.current = true;
    clearDraft(key);
    setLeaving(true);
    leave.current();
    latest.current.router.back();
  }, [key]);

  const dispatch = useCallback((a: FormAction): void => {
    rawDispatch(a);
    // A message that named a field goes when that field changes.
    if (a.type === 'name' || a.type === 'notes' || a.type === 'link') {
      setFieldErrors((e) => (e[a.type] === undefined ? e : { ...e, [a.type]: undefined }));
    }
  }, []);

  const markReadOnly = useCallback((): void => {
    setReadOnlyHit(true);
  }, []);

  const explain = useCallback(
    (out: Exclude<WriteOutcome, { kind: 'ok' }>): void => {
      if (out.kind === 'read_only') markReadOnly();
      else setMessage(COPY.saveFailed);
    },
    [markReadOnly],
  );

  // -- close and the discard prompt -------------------------------------------------------------

  const isEdit = state.mode === 'edit';
  const close = (): void => {
    if (inFlight.current) return;
    if (!dirty) {
      finish();
      return;
    }
    const words = isEdit ? COPY.extra.discardChanges : COPY.discard;
    // Keep editing is the cancel button, so the system back gesture and a tap outside choose it.
    Alert.alert(
      words.title,
      undefined,
      [
        { text: words.keep, style: 'cancel' },
        { text: words.action, style: 'destructive', onPress: finish },
      ],
      { cancelable: true },
    );
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  onPrevented.current = () => {
    if (!inFlight.current) close();
  };

  // The Android back button asks the same question. A clean form lets the system go back; a running
  // write holds the form. Only while this screen is focused, so a screen opened over it keeps its own back.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (inFlight.current) return true;
        if (!isDirty(stateRef.current)) return false;
        closeRef.current();
        return true;
      });
      return () => sub.remove();
    }, []),
  );

  // -- save -------------------------------------------------------------------------------------

  const fail = (result: SaveFailure): void => {
    release();
    if (result.reason === 'read_only') {
      markReadOnly();
      return;
    }
    if (result.reason === 'payload_too_large') {
      setFieldErrors(
        result.field === 'name'
          ? { name: COPY.extra.nameTooLong }
          : { notes: COPY.extra.notesTooLong },
      );
      return;
    }
    setMessage(COPY.saveFailed);
  };

  const handleResult = (result: SaveResult, plan: { created: boolean }, label: string): void => {
    switch (result.status) {
      case 'saved': {
        finish();
        if (!plan.created) return;
        const id = result.ideaId;
        latest.current.toast.show({
          message: addedToast(label),
          actionLabel: COPY.undo,
          onAction: () => undoAdd(session, id, latest.current.toast.show),
        });
        return;
      }
      case 'saved_unconfirmed': {
        if (!plan.created) {
          // An edit has no card to wait on, and saving it twice is harmless: stay and let the
          // person try again rather than claim it saved.
          release();
          setMessage(COPY.extra.editUnconfirmed);
          return;
        }
        // The idea may or may not exist. The Ideas tab shows it as "Checking that this saved" and
        // settles it; the whole form goes with it so "Add again" brings everything back.
        pendingSaves.add(result.ideaId, label, encodeRetry(stateRef.current));
        finish();
        // The chosen labels were held back because the idea write was not confirmed. Say so the same
        // way the partial result does; the person can add them from the edit screen.
        if (result.labelsSkipped !== undefined && result.labelsSkipped.length > 0) {
          latest.current.toast.show({
            message: COPY.extra.labelNotAdded(result.labelsSkipped.join(', ')),
          });
        }
        return;
      }
      case 'partial': {
        finish();
        latest.current.toast.show({
          message: COPY.extra.labelNotAdded(result.failedLabels.join(', ')),
        });
        return;
      }
      case 'failed':
        fail(result);
        return;
    }
  };

  const save = (): void => {
    if (inFlight.current || readOnly) return;
    const checked = validateForm(state);
    if (!checked.ok) {
      setSubmitted(true);
      setMessage(COPY.extra.fixFields);
      return;
    }
    const plan = toSavePlan(state);
    if (plan === null) {
      // Nothing changed (an edit): there is nothing to write.
      finish();
      return;
    }
    if (!begin()) return;
    setFieldErrors({});
    const label = state.name.trim();
    const created = plan.create !== undefined;
    void saveIdea(session, plan).then(
      (result) => handleResult(result, { created }, label),
      () => {
        release();
        setMessage(COPY.saveFailed);
      },
    );
  };

  const saveBlocked = (): void => {
    if (state.name.trim() === '') setSubmitted(true);
  };

  // An empty name is not told off on open: its error waits for a typed character or a Save. Every
  // other check only has something to say once there is text in the field.
  const checked = validateForm(state);
  const showName = submitted || isEdit || state.name !== '';
  const errors: FormErrors = {};
  if (!checked.ok) {
    for (const [field, text] of Object.entries(checked.errors)) {
      if (field !== 'name' || showName) errors[field as keyof FormErrors] = text;
    }
  }
  for (const [field, text] of Object.entries(fieldErrors)) {
    if (text !== undefined) errors[field as keyof FormErrors] = text;
  }

  return {
    draftKey: key,
    state,
    dispatch,
    errors,
    dirty,
    busy,
    message,
    readOnly,
    saveDisabled: readOnly || state.name.trim() === '',
    save,
    saveBlocked,
    close,
    run: {
      session,
      begin,
      release,
      finish,
      setMessage,
      markReadOnly,
      showErrors: () => setSubmitted(true),
      explain,
      inFlight,
    },
  };
}

// Undo for an add: the idea the form made is deleted. The toast host outlives the form, so this
// holds only the session and the id.
function undoAdd(session: IdeasSession, id: string, show: (t: { message: string }) => void): void {
  void deleteIdea(session, id).then((out) => {
    if (out.kind !== 'ok' && out.kind !== 'maybe_saved') show({ message: COPY.saveFailed });
  });
}
