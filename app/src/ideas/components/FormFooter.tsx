// The pinned foot of both form routes: why the last attempt did not go through, and Save. Save is
// disabled until the name has text, and a tap while it is disabled says what is missing, next to the
// field (Q5). It shows its loading state the moment it is pressed and ignores presses until the
// write answers (Q1, Q3).

import type { ReactElement, ReactNode } from 'react';
import { Platform } from 'react-native';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import type { IdeaForm } from '../use-idea-form';
import { FormNotice } from './FormScreen';
import { SpaceBanner } from '../../pairing/components/SpaceBanner';

/**
 * Why the last attempt did not go through. On iOS Save is in the header, so this is all that is left of
 * the footer and it sits under the header instead.
 */
export function FormMessage(p: { form: IdeaForm }): ReactElement | null {
  return p.form.message !== null ? (
    <FormNotice text={p.form.message} testID="form-message" />
  ) : null;
}

/** Android's pinned foot: the message and the Save button. */
export function FormFooter(p: { form: IdeaForm }): ReactElement {
  const { form } = p;
  return (
    <>
      <FormMessage form={form} />
      <Button
        label={COPY.form.save}
        disabled={form.saveDisabled}
        loading={form.busy}
        onDisabledPress={form.saveBlocked}
        onPress={form.save}
        testID="form-save"
      />
    </>
  );
}

/**
 * What both form routes put around the fields. iOS: the read-only notice and the message sit under the
 * header (Save is a header item, so there is no footer). Android: the notice only, and the pinned footer.
 */
export function formNotice(form: IdeaForm): ReactNode {
  return (
    <>
      {form.readOnly ? <SpaceBanner plainLine /> : null}
      {Platform.OS === 'ios' ? <FormMessage form={form} /> : null}
    </>
  );
}

export function formFooter(form: IdeaForm): ReactNode {
  return Platform.OS === 'ios' ? undefined : <FormFooter form={form} />;
}

/**
 * The header's Save. It stays pressable with an empty name (a native item cannot show a disabled
 * press), and then says what is missing next to the field, as the disabled Android button does (Q5).
 */
export function headerSave(form: IdeaForm): () => void {
  return () => (form.saveDisabled ? form.saveBlocked() : form.save());
}
