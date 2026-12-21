import { useEffect, useRef, type ReactElement } from 'react';
import { useRouter } from 'expo-router';
import { FormScreen } from '../ideas/components/FormScreen';
import { SpaceBanner } from '../pairing/components/SpaceBanner';
import { StarterFooter, StarterStack } from '../ideas/components/StarterStack';
import { COPY } from '../ideas/copy';
import { useStarterStack } from '../ideas/use-starter-stack';
import { useToast } from '../ui/ToastHost';

// The starter ideas stack: one card at a time to keep or skip. Done (or closing the sheet any other
// way) goes back to the Ideas tab and says how many ideas were added, once.
export default function StarterRoute(): ReactElement {
  const router = useRouter();
  const toast = useToast();
  const stack = useStarterStack();

  const toastRef = useRef(toast);
  toastRef.current = toast;
  const keepsRef = useRef(0);
  keepsRef.current = stack.keeps;
  const reported = useRef(false);
  const report = (): void => {
    if (reported.current || keepsRef.current === 0) return;
    reported.current = true;
    toastRef.current.show({ message: COPY.extra.addedIdeas(keepsRef.current) });
  };
  const reportRef = useRef(report);
  reportRef.current = report;
  // A swipe down or the system back gesture closes the screen without Done: the count still shows.
  useEffect(() => () => reportRef.current(), []);

  const done = (): void => {
    report();
    router.back();
  };

  return (
    <FormScreen
      title={COPY.starter.title}
      onClose={done}
      notice={stack.canAdd ? undefined : <SpaceBanner plainLine />}
      footer={<StarterFooter stack={stack} onDone={done} />}
    >
      <StarterStack stack={stack} />
    </FormScreen>
  );
}
