// The pinned foot of both form routes: why the last attempt did not go through, and Save. Save is
// disabled until the name has text, and a tap while it is disabled says what is missing, next to the
// field (Q5). It shows its loading state the moment it is pressed and ignores presses until the
// write answers (Q1, Q3).

import type { ReactElement } from 'react';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import type { IdeaForm } from '../use-idea-form';
import { FormNotice } from './FormScreen';

export function FormFooter(p: { form: IdeaForm }): ReactElement {
  const { form } = p;
  return (
    <>
      {form.message !== null ? <FormNotice text={form.message} testID="form-message" /> : null}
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

/** The read-only notice under the header. Nothing when the session can write. */
export function ReadOnlyNotice(p: { form: IdeaForm }): ReactElement | null {
  return p.form.readOnly ? (
    <FormNotice text={COPY.extra.readOnly} testID="read-only-notice" />
  ) : null;
}
