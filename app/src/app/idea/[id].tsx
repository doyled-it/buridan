import { useReducer, useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ideaView } from '@buridan/core';
import type { IdeaView } from '@buridan/core';
import { COPY } from '../../ideas/copy';
import { FormFields } from '../../ideas/components/FormFields';
import { FormScreen } from '../../ideas/components/FormScreen';
import { formReducer, initialEdit, validateForm } from '../../ideas/form-model';
import { useSnapshot } from '../../ideas/session';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';

function EditForm(p: { view: IdeaView; onClose: () => void }): ReactElement {
  const [state, dispatch] = useReducer(formReducer, p.view, initialEdit);
  const checked = validateForm(state);
  return (
    <FormScreen title={COPY.extra.editTitle} onClose={p.onClose}>
      <FormFields state={state} dispatch={dispatch} errors={checked.ok ? {} : checked.errors} />
    </FormScreen>
  );
}

// Edit an idea. The idea is read once when the screen opens, so a later change from the partner never
// replaces what the person is typing. An id that is unknown or deleted shows a short message.
// Task 26 adds Save, delete and the discard guard.
export default function EditIdea(): ReactElement {
  const router = useRouter();
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const snapshot = useSnapshot();
  const [view] = useState<IdeaView | undefined>(() => {
    const found = typeof id === 'string' ? ideaView(snapshot.model, id) : undefined;
    return found !== undefined && !found.deleted ? found : undefined;
  });
  const close = (): void => router.back();
  if (view === undefined) {
    return (
      <FormScreen title={COPY.extra.editTitle} onClose={close}>
        <View testID="idea-not-found" style={{ paddingTop: theme.space[4] }}>
          <AppText>{COPY.extra.ideaNotFound}</AppText>
        </View>
      </FormScreen>
    );
  }
  return <EditForm view={view} onClose={close} />;
}
