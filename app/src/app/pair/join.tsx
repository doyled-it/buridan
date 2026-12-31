import type { ReactElement } from 'react';
import { RouteAlive } from '../../pairing/route-alive';
import { useRouter } from 'expo-router';
import { JoinScreen } from '../../pairing/components/JoinScreen';
import { useJoin } from '../../pairing/use-join';

// The joiner's screen: the pre-scan notice, the camera permission, the scanner and the states after
// a scan. The logic is in `useJoin` (it cancels the pairing session when the route is left), the
// drawing in `JoinScreen`. Nothing about the code is in the route's params or state.
export default function JoinRoute(): ReactElement {
  const router = useRouter();
  // "See our list": the route is a modal over the tabs; `dismissTo('/')` pops back to the tab bar and
  // selects the Ideas tab (the `(tabs)/index` route).
  const join = useJoin(
    () => router.back(),
    () => router.dismissTo('/'),
  );
  return (
    <RouteAlive>
      <JoinScreen join={join} />
    </RouteAlive>
  );
}
