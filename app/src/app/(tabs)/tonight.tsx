import { Link } from 'expo-router';
import type { ReactElement } from 'react';
import { PlaceholderScreen } from '../../shell/PlaceholderScreen';

// placeholder: replaced by decide-screens. Tonight is where picking will live.
export default function Tonight(): ReactElement {
  return (
    <PlaceholderScreen>
      {/* Only a build made with the flag has the route; elsewhere Metro folds this branch away. */}
      {process.env.EXPO_PUBLIC_RUNTIME_CHECK === '1' ? (
        <Link href="/runtime-check">Runtime check</Link>
      ) : null}
    </PlaceholderScreen>
  );
}
