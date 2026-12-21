// The labels sheet body (ideas-screens design 6.7, mockup h-labels): every label with its idea count
// and a rename pencil, a "New label" row, and the intro and footer. Three modes share it: `filter`
// (the Ideas tab's Labels chip; check marks, multi-select), `attach` (the idea form's Labels row;
// check marks, at most 20, a new label is a `new:` placeholder the form writes on Save) and `manage`
// (no selection). It holds no selection of its own: the screen passes `selected` and takes every
// change through `onChange`.
//
// Remove is the one confirmation in the app because it changes both phones (Q4). A swipe left on a
// row reveals Remove, and the rename editor has a Remove button, so a swipe is never the only path.
//
// Privacy: nothing here reads a reaction. No timers; focus returns to the row's pencil when an editor
// closes (Q6).

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  Alert,
  findNodeHandle,
  Pressable,
  View,
  type HostInstance,
} from 'react-native';
import { LIMITS, listLabels } from '@buridan/core';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { TextField } from '../../ui/TextField';
import { useToast } from '../../ui/ToastHost';
import { useCapabilities } from '../capabilities';
import { COPY, ideasCount } from '../copy';
import { NEW_LABEL_PREFIX, newLabelId } from '../form-model';
import { attachLimit, labelCounts, planNewLabel, planRename } from '../label-ops';
import { useIdeasSession, useSnapshot } from '../session';
import { createLabel, removeLabel, renameLabel } from '../write-flow';
import { FormNotice } from './FormScreen';
import { SwipeRow } from './SwipeRow';

export type LabelsPanelProps = {
  mode: 'filter' | 'attach' | 'manage';
  /** Selected label ids. In attach mode this may hold `new:<name>` placeholders. */
  selected: readonly string[];
  onChange: (ids: string[]) => void;
  /**
   * Attach mode: how many labels the idea has, when the screen knows more than `selected` says. The
   * 20 label limit applies to the larger of the two.
   */
  ideaLabelCount?: number;
};

type NameProblem = 'empty' | 'too_long' | 'duplicate';

function problemText(problem: NameProblem, name: string): string {
  if (problem === 'duplicate') return COPY.extra.labelExists(name);
  return problem === 'empty' ? COPY.form.nameError : COPY.extra.nameTooLong;
}

function focusNode(node: HostInstance | null | undefined): void {
  const handle = findNodeHandle(node ?? null);
  if (typeof handle === 'number') AccessibilityInfo.setAccessibilityFocus(handle);
}

function IconButton(p: {
  label: string;
  onPress: () => void;
  buttonRef?: (node: HostInstance | null) => void;
  testID?: string;
}): ReactElement {
  const theme = useTheme();
  return (
    <Pressable
      ref={p.buttonRef}
      testID={p.testID}
      accessibilityRole="button"
      accessibilityLabel={p.label}
      onPress={p.onPress}
      style={({ pressed }) => ({
        minWidth: theme.hit,
        minHeight: theme.hit,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: theme.radius.full,
        backgroundColor: pressed ? theme.colors.surface2 : 'transparent',
      })}
    >
      <Icon name="pencil" size={20} color={theme.colors.accentText} />
    </Pressable>
  );
}

// One text field with its buttons, used to rename a label and to name a new one.
function NameEditor(p: {
  fieldLabel: string;
  initial: string;
  primaryLabel: string;
  primaryId: string;
  busy: boolean;
  error: string | undefined;
  onSubmit: (text: string) => void;
  onCancel: () => void;
  onRemove?: () => void;
  onTyped: () => void;
  idPrefix: string;
}): ReactElement {
  const theme = useTheme();
  const [text, setText] = useState(p.initial);
  return (
    <View
      testID={`${p.idPrefix}-editor`}
      style={{
        gap: theme.space[3],
        padding: theme.space[4],
        backgroundColor: theme.colors.surface,
      }}
    >
      <TextField
        label={p.fieldLabel}
        value={text}
        onChangeText={(t) => {
          setText(t);
          p.onTyped();
        }}
        error={p.error}
        autoFocus
        testID={`${p.idPrefix}-name-input`}
      />
      <Button
        label={p.primaryLabel}
        loading={p.busy}
        onPress={() => p.onSubmit(text)}
        testID={p.primaryId}
      />
      {p.onRemove !== undefined ? (
        <Button
          label={COPY.extra.removeLabelAction}
          icon="trash-2"
          variant="destructive"
          disabled={p.busy}
          onPress={p.onRemove}
          testID="label-remove"
        />
      ) : null}
      <Button
        label={COPY.extra.cancelLabel}
        variant="quiet"
        disabled={p.busy}
        onPress={p.onCancel}
        testID={`${p.idPrefix}-cancel`}
      />
    </View>
  );
}

export function LabelsPanel(p: LabelsPanelProps): ReactElement {
  const { mode, selected, onChange } = p;
  const theme = useTheme();
  const { colors } = theme;
  const session = useIdeasSession();
  const snapshot = useSnapshot();
  const toast = useToast();
  const { model, version } = snapshot;
  const { canLabel } = useCapabilities();
  const labels = useMemo(() => listLabels(model), [version]);
  const counts = useMemo(() => labelCounts(model), [version]);
  const liveIds = useMemo(() => new Set(labels.map((l) => l.id)), [labels]);
  const selectable = mode !== 'manage';

  // A label the partner removed while it was chosen drops out of the selection.
  const live = useMemo(
    () => selected.filter((id) => id.startsWith(NEW_LABEL_PREFIX) || liveIds.has(id)),
    [selected, liveIds],
  );
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (live.length !== selected.length) onChangeRef.current(live);
  }, [live, selected]);

  const limit = attachLimit(live);
  const atLimit =
    mode === 'attach' && (limit.atLimit || (p.ideaLabelCount ?? 0) >= LIMITS.labelsPerIdea);

  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editorError, setEditorError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const removed = useRef(new Set<string>());
  const pencils = useRef(new Map<string, HostInstance>());
  const newButton = useRef<HostInstance | null>(null);
  const refocus = useRef<string | 'new' | null>(null);
  // What an answer that arrives later must see, not what the render that asked had.
  const latest = useRef({ live, editing });
  latest.current = { live, editing };

  // Focus returns to the control that opened an editor once it closes (Q6).
  useEffect(() => {
    if (editing !== null || creating || refocus.current === null) return;
    const target = refocus.current;
    refocus.current = null;
    focusNode(
      target === 'new' ? newButton.current : (pencils.current.get(target) ?? newButton.current),
    );
  }, [editing, creating]);

  const closeEditor = (): void => {
    refocus.current = editing ?? (creating ? 'new' : null);
    setEditing(null);
    setCreating(false);
    setEditorError(undefined);
  };
  const openRename = (id: string): void => {
    setCreating(false);
    setEditorError(undefined);
    setEditing(id);
  };

  const toggle = (id: string): void => {
    if (live.includes(id)) {
      onChange(live.filter((x) => x !== id));
    } else if (!atLimit) {
      onChange([...live, id]);
    }
  };

  // -- rename -----------------------------------------------------------------------------------

  const submitRename = (id: string, text: string): void => {
    const plan = planRename(labels, id, text);
    if (!plan.ok) {
      setEditorError(problemText(plan.reason, text.trim()));
      return;
    }
    if (plan.name === labels.find((l) => l.id === id)?.name) {
      closeEditor();
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void renameLabel(session, id, plan.name).then(
      (out) => {
        inFlight.current = false;
        setBusy(false);
        if (out.kind === 'ok' || out.kind === 'maybe_saved' || out.kind === 'read_only') {
          closeEditor();
        } else {
          setEditorError(COPY.saveFailed);
        }
      },
      () => {
        inFlight.current = false;
        setBusy(false);
        setEditorError(COPY.saveFailed);
      },
    );
  };

  // -- remove -----------------------------------------------------------------------------------

  const doRemove = (id: string): void => {
    if (inFlight.current || removed.current.has(id)) return;
    inFlight.current = true;
    setBusy(true);
    const fail = (): void => {
      if (latest.current.editing === id) setEditorError(COPY.saveFailed);
      else toast.show({ message: COPY.saveFailed });
    };
    void removeLabel(session, id).then(
      (out) => {
        inFlight.current = false;
        setBusy(false);
        if (out.kind !== 'ok' && out.kind !== 'maybe_saved') {
          if (out.kind !== 'read_only') fail();
          return;
        }
        removed.current.add(id);
        if (latest.current.editing === id) closeEditor();
        const now = latest.current.live;
        if (now.includes(id)) onChange(now.filter((x) => x !== id));
      },
      () => {
        inFlight.current = false;
        setBusy(false);
        fail();
      },
    );
  };

  const askRemove = (id: string): void => {
    const name = labels.find((l) => l.id === id)?.name ?? '';
    // Keep label is the cancel button, so the system back gesture and a tap outside choose it.
    Alert.alert(
      COPY.extra.removeLabelTitle(name),
      COPY.removeLabel.body,
      [
        { text: COPY.removeLabel.keep, style: 'cancel' },
        { text: COPY.removeLabel.remove, style: 'destructive', onPress: () => doRemove(id) },
      ],
      { cancelable: true },
    );
  };

  // -- create -----------------------------------------------------------------------------------

  const submitNew = (text: string): void => {
    const plan = planNewLabel(labels, text);
    if (plan.kind === 'invalid') {
      setEditorError(problemText(plan.reason, text.trim()));
      return;
    }
    if (plan.kind === 'select') {
      if (mode === 'manage') {
        setEditorError(COPY.extra.labelExists(text.trim()));
        return;
      }
      if (!live.includes(plan.id)) {
        if (atLimit) {
          setEditorError(COPY.extra.labelLimit);
          return;
        }
        onChange([...live, plan.id]);
      }
      closeEditor();
      return;
    }
    if (mode === 'attach') {
      const pending = newLabelId(plan.name);
      const same = live.find((id) => id.toLowerCase() === pending.toLowerCase());
      if (same === undefined) {
        if (atLimit) {
          setEditorError(COPY.extra.labelLimit);
          return;
        }
        onChange([...live, pending]);
      }
      closeEditor();
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void createLabel(session, plan.name).then(
      (out) => {
        inFlight.current = false;
        setBusy(false);
        if (out.kind === 'ok') {
          if (mode === 'filter') onChange([...live, session.ideaIdFor(out.counter)]);
          closeEditor();
        } else if (out.kind === 'maybe_saved' || out.kind === 'read_only') {
          closeEditor();
        } else {
          setEditorError(COPY.saveFailed);
        }
      },
      () => {
        inFlight.current = false;
        setBusy(false);
        setEditorError(COPY.saveFailed);
      },
    );
  };

  // -- rows -------------------------------------------------------------------------------------

  const rowStyle = (first: boolean) => ({
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: colors.surface,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: colors.line,
  });

  const rowBody = (id: string, name: string, detail: string, isSelected: boolean): ReactElement => (
    <>
      <View style={{ width: 24, alignItems: 'center' }}>
        {selectable && isSelected ? (
          <Icon name="check" size={20} color={colors.accentText} testID={`label-row-${id}-check`} />
        ) : null}
      </View>
      <View style={{ flex: 1, paddingVertical: theme.space[3], paddingLeft: theme.space[2] }}>
        <AppText
          style={{ fontFamily: isSelected ? fontFamilies.bodyBold : fontFamilies.bodyMedium }}
        >
          {name}
        </AppText>
      </View>
      <AppText variant="small" tone="ink2" style={{ paddingHorizontal: theme.space[2] }}>
        {detail}
      </AppText>
    </>
  );

  const canEdit = canLabel;
  const rows: ReactElement[] = [];
  let index = 0;
  for (const label of labels) {
    const first = index === 0;
    index += 1;
    if (canEdit && editing === label.id) {
      rows.push(
        <View key={label.id} style={{ borderTopWidth: first ? 0 : 1, borderTopColor: colors.line }}>
          <NameEditor
            idPrefix="label"
            fieldLabel={COPY.extra.labelNameField}
            initial={label.name}
            primaryLabel={COPY.extra.saveLabel}
            primaryId="label-save"
            busy={busy}
            error={editorError}
            onTyped={() => setEditorError(undefined)}
            onSubmit={(text) => submitRename(label.id, text)}
            onCancel={closeEditor}
            onRemove={() => askRemove(label.id)}
          />
        </View>,
      );
      continue;
    }
    const isSelected = selectable && live.includes(label.id);
    const detail = ideasCount(counts.get(label.id) ?? 0);
    const accessibleName = `${label.name}, ${detail}`;
    const disabled = selectable && !isSelected && atLimit;
    const body = rowBody(label.id, label.name, detail, isSelected);
    const main = selectable ? (
      <Pressable
        testID={`label-row-${label.id}`}
        accessibilityRole="checkbox"
        accessibilityLabel={accessibleName}
        accessibilityState={{ checked: isSelected, disabled }}
        disabled={disabled}
        onPress={() => toggle(label.id)}
        style={({ pressed }) => ({
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: theme.hit,
          paddingLeft: theme.space[3],
          opacity: disabled ? 0.55 : 1,
          backgroundColor: pressed ? colors.surface2 : colors.surface,
        })}
      >
        {body}
      </Pressable>
    ) : canEdit ? (
      <Pressable
        testID={`label-row-${label.id}`}
        accessibilityRole="button"
        accessibilityLabel={accessibleName}
        onPress={() => openRename(label.id)}
        style={({ pressed }) => ({
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: theme.hit,
          paddingLeft: theme.space[3],
          backgroundColor: pressed ? colors.surface2 : colors.surface,
        })}
      >
        {body}
      </Pressable>
    ) : (
      <View
        testID={`label-row-${label.id}`}
        accessible
        accessibilityLabel={accessibleName}
        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: theme.space[3] }}
      >
        {body}
      </View>
    );
    rows.push(
      <View key={label.id} style={{ borderTopWidth: first ? 0 : 1, borderTopColor: colors.line }}>
        <SwipeRow
          enabled={canEdit}
          actionLabel={COPY.extra.swipeRemove}
          onDelete={() => askRemove(label.id)}
        >
          <View style={rowStyle(true)}>
            {main}
            {canEdit ? (
              <IconButton
                testID={`label-rename-${label.id}`}
                label={COPY.extra.renameLabel(label.name)}
                onPress={() => openRename(label.id)}
                buttonRef={(node) => {
                  if (node === null) pencils.current.delete(label.id);
                  else pencils.current.set(label.id, node);
                }}
              />
            ) : null}
          </View>
        </SwipeRow>
      </View>,
    );
  }

  // Labels created in the form and not written yet (attach mode only).
  for (const id of live) {
    if (!id.startsWith(NEW_LABEL_PREFIX)) continue;
    const name = id.slice(NEW_LABEL_PREFIX.length);
    const first = index === 0;
    index += 1;
    rows.push(
      <View key={id} style={{ borderTopWidth: first ? 0 : 1, borderTopColor: colors.line }}>
        <View style={rowStyle(true)}>
          <Pressable
            testID={`label-row-${id}`}
            accessibilityRole="checkbox"
            accessibilityLabel={`${name}, ${COPY.extra.labelPending}`}
            accessibilityState={{ checked: true }}
            onPress={() => toggle(id)}
            style={{
              flex: 1,
              flexDirection: 'row',
              alignItems: 'center',
              minHeight: theme.hit,
              paddingLeft: theme.space[3],
            }}
          >
            {rowBody(id, name, COPY.extra.labelPending, true)}
          </Pressable>
        </View>
      </View>,
    );
  }

  return (
    <View testID="labels-panel" style={{ gap: theme.space[4] }}>
      <AppText variant="small" tone="ink2">
        {COPY.labels.intro}
      </AppText>
      <View
        style={{
          borderRadius: theme.radius.card,
          borderWidth: 1.5,
          borderColor: colors.line,
          overflow: 'hidden',
          backgroundColor: colors.surface,
        }}
      >
        {rows}
      </View>
      {canEdit && creating ? (
        <View
          style={{
            borderRadius: theme.radius.card,
            borderWidth: 1.5,
            borderColor: colors.line,
            overflow: 'hidden',
          }}
        >
          <NameEditor
            idPrefix="label-new"
            fieldLabel={COPY.extra.newLabelField}
            initial=""
            primaryLabel={COPY.extra.addLabel}
            primaryId="label-add"
            busy={busy}
            error={editorError}
            onTyped={() => setEditorError(undefined)}
            onSubmit={submitNew}
            onCancel={closeEditor}
          />
        </View>
      ) : canEdit ? (
        <Button
          label={COPY.labels.newLabel}
          icon="plus"
          variant="secondary"
          disabled={atLimit}
          onPress={() => {
            setEditing(null);
            setEditorError(undefined);
            setCreating(true);
          }}
          buttonRef={(node) => {
            newButton.current = node;
          }}
          testID="label-new"
        />
      ) : null}
      {atLimit ? <FormNotice text={COPY.extra.labelLimit} testID="label-limit" /> : null}
      {canEdit ? (
        <AppText variant="caption" tone="ink2">
          {COPY.labels.footer}
        </AppText>
      ) : null}
    </View>
  );
}
