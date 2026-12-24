import { useEffect, useRef, type ReactElement } from 'react';
import { Platform } from 'react-native';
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

  // iOS: Done is a header item, so the footer keeps only Keep, Skip and Back, and has nothing at the end.
  const ios = Platform.OS === 'ios';
  const atEnd = stack.ready && stack.card === null;
  const footer =
    ios && atEnd ? undefined : (
      <StarterFooter stack={stack} onDone={ios ? undefined : done} onDoneForNow={done} />
    );

  return (
    <FormScreen
      title={COPY.starter.title}
      screen="starter"
      onClose={done}
      notice={stack.canAdd ? undefined : <SpaceBanner plainLine />}
      footer={footer}
    >
      <StarterStack stack={stack} />
    </FormScreen>
  );
}
