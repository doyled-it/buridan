import { useEffect, useRef, useState, type ReactElement } from 'react';
import { AccessibilityInfo, findNodeHandle, View, type HostInstance } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ideaView } from '@buridan/core';
import type { IdeaView } from '@buridan/core';
import { ChangeKindPanel } from '../../ideas/components/ChangeKindPanel';
import { FormFields } from '../../ideas/components/FormFields';
import { formFooter, formNotice, headerSave } from '../../ideas/components/FormFooter';
import { FormScreen } from '../../ideas/components/FormScreen';
import { useCapabilities } from '../../ideas/capabilities';
import { COPY } from '../../ideas/copy';
import { initialEdit } from '../../ideas/form-model';
import { useSnapshot } from '../../ideas/session';
import { useEditActions } from '../../ideas/use-edit-actions';
import { useIdeaForm } from '../../ideas/use-idea-form';
import { useLabelsRow } from '../../ideas/use-labels-row';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';

// Moves screen reader focus to a node, when it is there.
function focusNode(node: HostInstance | null): void {
  const handle = findNodeHandle(node);
  if (typeof handle === 'number') AccessibilityInfo.setAccessibilityFocus(handle);
}

function EditForm(p: { view: IdeaView }): ReactElement {
  const theme = useTheme();
  const form = useIdeaForm(p.view.id, () => initialEdit(p.view));
  const caps = useCapabilities();
  // A copy that cannot write opens the idea as a view: no Save, Delete or Change kind at all. A
  // session that turns read-only while the form is open keeps them, disabled, so nothing jumps.
  const viewOnly = useRef(!caps.canEdit).current;
  const actions = useEditActions(form, p.view);
  const labelsRow = useLabelsRow(form);
  const headingRef = useRef<HostInstance>(null);
  const toggleRef = useRef<HostInstance>(null);
  const wasOpen = useRef(false);

  // Focus moves into the panel when it opens and back to the Change kind button when it closes (Q6).
  useEffect(() => {
    if (actions.panelOpen) focusNode(headingRef.current);
    else if (wasOpen.current) focusNode(toggleRef.current);
    wasOpen.current = actions.panelOpen;
  }, [actions.panelOpen]);

  return (
    <FormScreen
      title={COPY.extra.editTitle}
      screen="edit"
      onClose={form.close}
      onSave={headerSave(form)}
      header={{ canSave: !viewOnly, saveDisabled: form.busy || form.readOnly }}
      notice={formNotice(form)}
      footer={viewOnly ? undefined : formFooter(form)}
    >
      <FormFields
        state={form.state}
        dispatch={form.dispatch}
        errors={form.errors}
        readOnly={form.readOnly}
        {...labelsRow}
      />
      {viewOnly ? null : (
        <View style={{ gap: theme.space[3], paddingTop: theme.space[6] }}>
          {actions.panelOpen ? (
            <ChangeKindPanel
              kinds={actions.otherKinds}
              chosen={actions.chosen}
              busy={form.busy}
              onChoose={actions.choose}
              onConfirm={actions.confirm}
              onCancel={actions.closePanel}
              headingRef={headingRef}
            />
          ) : actions.locked ? null : (
            <Button
              label={COPY.form.changeKind}
              variant="secondary"
              disabled={form.readOnly || !caps.canDelete}
              onPress={actions.openPanel}
              buttonRef={toggleRef}
              testID="change-kind"
            />
          )}
          <Button
            label={COPY.extra.deleteIdea}
            icon="trash-2"
            variant="destructive"
            disabled={form.readOnly || !caps.canDelete}
            onPress={actions.remove}
            testID="delete-idea"
          />
        </View>
      )}
    </FormScreen>
  );
}

// Edit an idea. The idea is read once when the screen opens, so a later change from the partner never
// replaces what the person is typing. An id that is unknown or deleted shows a short message.
export default function EditIdea(): ReactElement {
  const router = useRouter();
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const snapshot = useSnapshot();
  const [view] = useState<IdeaView | undefined>(() => {
    const found = typeof id === 'string' ? ideaView(snapshot.model, id) : undefined;
    return found !== undefined && !found.deleted ? found : undefined;
  });
  if (view === undefined) {
    return (
      <FormScreen
        title={COPY.extra.editTitle}
        screen="edit"
        header={{ canSave: false }}
        onClose={() => router.back()}
      >
        <View testID="idea-not-found" style={{ paddingTop: theme.space[4] }}>
          <AppText>{COPY.extra.ideaNotFound}</AppText>
        </View>
      </FormScreen>
    );
  }
  return <EditForm view={view} />;
}
