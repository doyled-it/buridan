import { useReducer, type ReactElement } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { isKind } from '@buridan/core';
import { COPY } from '../../ideas/copy';
import { FormFields } from '../../ideas/components/FormFields';
import { FormScreen } from '../../ideas/components/FormScreen';
import { formReducer, initialCreate, validateForm } from '../../ideas/form-model';

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

// Add an idea. The Ideas tab passes the active kind filter and any text from the search bar.
// Task 26 adds Save and the discard guard.
export default function NewIdea(): ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{ filterKind?: string; initialName?: string }>();
  const [state, dispatch] = useReducer(formReducer, params, (p) => {
    const kind = first(p.filterKind);
    return initialCreate({
      filterKind: isKind(kind) ? kind : null,
      lastKind: null,
      initialName: first(p.initialName),
    });
  });
  // Errors show once the person has typed; an empty form is not told off on open.
  const checked = validateForm(state);
  const errors = !checked.ok && state.name !== '' ? checked.errors : {};
  return (
    <FormScreen title={COPY.form.newTitle} onClose={() => router.back()}>
      <FormFields state={state} dispatch={dispatch} errors={errors} />
    </FormScreen>
  );
}
