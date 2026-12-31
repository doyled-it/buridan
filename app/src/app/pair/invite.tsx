import type { ReactElement } from 'react';
import { RouteAlive } from '../../pairing/route-alive';
import { useRouter } from 'expo-router';
import { InviteScreen } from '../../pairing/components/InviteScreen';
import { useInvite } from '../../pairing/use-invite';

// The inviter's screen: the pairing code, its countdown and Cancel. The logic is in `useInvite`
// (it starts the invite on mount and cancels it on close or unmount), the drawing in `InviteScreen`.
// Nothing about the code is in the route's params or state.
export default function InviteRoute(): ReactElement {
  const router = useRouter();
  const invite = useInvite(() => router.back());
  return (
    <RouteAlive>
      <InviteScreen invite={invite} />
    </RouteAlive>
  );
}
