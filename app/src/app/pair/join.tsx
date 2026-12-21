import type { ReactElement } from 'react';
import { useRouter } from 'expo-router';
import { JoinScreen } from '../../pairing/components/JoinScreen';
import { useJoin } from '../../pairing/use-join';

// The joiner's screen: the pre-scan notice, the camera permission, the scanner and the states after
// a scan. The logic is in `useJoin` (it cancels the pairing session when the route is left), the
// drawing in `JoinScreen`. Nothing about the code is in the route's params or state.
export default function JoinRoute(): ReactElement {
  const router = useRouter();
  const join = useJoin(() => router.back());
  return <JoinScreen join={join} />;
}
