import type { ReactElement } from 'react';
import { useRouter } from 'expo-router';
import { RecoveryPanel } from '../pairing/components/RecoveryPanel';
import { useRecovery } from '../pairing/use-recovery';

// The recovery screen for a phone whose keys are lost, do not match, are unreadable, or are present with an
// empty database (design 8). The logic is in `useRecovery`, the drawing in `RecoveryPanel`. The root shell
// reaches this route only in those boots (`recoveryBoot`) and removes it when the boot state ends. Close goes
// back to the read-only list; the reinstall boot has no list behind it, so it has no Close.
export default function RecoveryRoute(): ReactElement {
  const router = useRouter();
  return <RecoveryPanel recovery={useRecovery()} onClose={() => router.back()} />;
}
