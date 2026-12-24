// The line that says this copy cannot be changed: a polite status region, read out when it appears and
// never taking focus (Q8).
//
// placeholder: pairing-screens owns the real banner and recovery. This only says the copy is
// read-only, with no way to fix it from here.

import type { ReactElement } from 'react';
import { COPY } from '../copy';
import { FormNotice } from './FormScreen';

export function ReadOnlyNotice(p: { testID?: string }): ReactElement {
  return <FormNotice text={COPY.extra.readOnly} testID={p.testID ?? 'read-only-notice'} />;
}
