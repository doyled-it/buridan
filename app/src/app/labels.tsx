import { useSyncExternalStore, type ReactElement } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FormScreen } from '../ideas/components/FormScreen';
import { LabelsPanel } from '../ideas/components/LabelsPanel';
import { COPY } from '../ideas/copy';
import { labelPick } from '../ideas/label-pick';
import { ideasLabelFilter } from '../ideas/use-ideas-list';

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

// The labels sheet. From the Ideas tab it is the label filter: the selection is the tab's own filter
// store, so a change shows behind the sheet at once. From the idea form (`mode=attach`) it picks the
// labels of the idea: the selection lives in `labelPick`, which the form set before it pushed this
// route and listens to; nothing is written for a new label until the form saves.
export default function LabelsRoute(): ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string }>();
  const attach = first(params.mode) === 'attach';
  const filter = useSyncExternalStore(
    ideasLabelFilter.subscribe,
    ideasLabelFilter.get,
    ideasLabelFilter.get,
  );
  const picked = useSyncExternalStore(labelPick.subscribe, labelPick.get, labelPick.get);
  return (
    <FormScreen
      title={COPY.labels.title}
      screen="labels"
      closeLabel={COPY.done}
      onClose={() => router.back()}
    >
      <LabelsPanel
        mode={attach ? 'attach' : 'filter'}
        selected={attach ? picked : filter}
        onChange={(ids) => (attach ? labelPick.set(ids) : ideasLabelFilter.set(ids))}
      />
    </FormScreen>
  );
}
