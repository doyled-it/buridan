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
  // Close goes back; See our list and a successful start over land on the list, as the joiner does.
  const invite = useInvite(
    () => router.back(),
    () => router.dismissTo('/'),
  );
  return (
    <RouteAlive>
      <InviteScreen invite={invite} />
    </RouteAlive>
  );
}
