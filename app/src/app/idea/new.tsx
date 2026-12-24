import type { ReactElement } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { isKind } from '@buridan/core';
import { COPY } from '../../ideas/copy';
import { NEW_DRAFT_KEY, stateFromRetry } from '../../ideas/draft-store';
import { FormFields } from '../../ideas/components/FormFields';
import { formFooter, formNotice, headerSave } from '../../ideas/components/FormFooter';
import { FormScreen } from '../../ideas/components/FormScreen';
import { initialCreate } from '../../ideas/form-model';
import { pendingSaves } from '../../ideas/pending-saves';
import { useIdeaForm } from '../../ideas/use-idea-form';
import { useLabelsRow } from '../../ideas/use-labels-row';

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

// Add an idea. The Ideas tab passes the active kind filter and any text from the search bar. The form
// keeps its draft above the route (a remount finds it), takes back the text of a first idea that could
// not be confirmed ("Add again"), and asks before it throws anything away.
export default function NewIdea(): ReactElement {
  const params = useLocalSearchParams<{ filterKind?: string; initialName?: string }>();
  const form = useIdeaForm(NEW_DRAFT_KEY, () => {
    const kind = first(params.filterKind);
    const base = { filterKind: isKind(kind) ? kind : null, lastKind: null };
    // "Add again" from the Ideas tab: the stash is read once, here, and the form it makes is stored
    // at once (see useIdeaForm), so a second build of this state never finds the stash empty.
    const retry = pendingSaves.takeRetry();
    if (retry !== null) return stateFromRetry(retry, base);
    return initialCreate({ ...base, initialName: first(params.initialName) });
  });
  const labelsRow = useLabelsRow(form);
  return (
    <FormScreen
      title={COPY.form.newTitle}
      screen="new"
      onClose={form.close}
      onSave={headerSave(form)}
      header={{ saveDisabled: form.busy || form.readOnly }}
      notice={formNotice(form)}
      footer={formFooter(form)}
    >
      <FormFields
        state={form.state}
        dispatch={form.dispatch}
        errors={form.errors}
        readOnly={form.readOnly}
        {...labelsRow}
      />
    </FormScreen>
  );
}
