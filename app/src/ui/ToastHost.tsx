import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, Animated, Platform, Pressable, View } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { COPY } from '../ideas/copy';
import { fontFamilies } from '../theme/fonts';
import { AppText } from '../theme/AppText';
import { useLargeText, useReducedMotion, useTheme } from '../theme/theme';
import { announce } from './feedback';
import { toastAnchor, type ViewRef } from './toast-anchor';

export type ToastSpec = {
  message: string;
  /** Label of the action button. Defaults to "Undo" when `onAction` is given. */
  actionLabel?: string;
  onAction?: () => void;
  /** How long the toast stays. Defaults to 6000 ms, or 15000 ms while a screen reader is on. */
  durationMs?: number;
};

export type ToastApi = {
  show: (toast: ToastSpec) => void;
  dismiss: () => void;
};

export const TOAST_MS = 6000;
export const TOAST_SCREEN_READER_MS = 15000;
const FADE_MS = 160;
const SIDE_MARGIN = 16;

type Active = ToastSpec & { id: number };

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (api == null) throw new Error('useToast needs a ToastHost');
  return api;
}

/**
 * Renders its children plus one toast at the bottom. A new toast replaces the old and restarts the
 * timer. The toast never takes focus: it is announced (iOS announcement, Android polite live region)
 * and its action is reachable by swipe like any other control. With reduced motion it appears with
 * no animation at all.
 */
export function ToastHost({
  children,
  bottomOffset = 16,
}: {
  children?: ReactNode;
  /** Distance from the bottom edge, so the toast clears a tab bar. */
  bottomOffset?: number;
}): ReactElement {
  const theme = useTheme();
  // The context, not the hook: the hook throws without a provider (a bare host in a test).
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const hostRef = useRef<ViewRef | null>(null);
  const [hostBottom, setHostBottom] = useState<number | null>(null);
  const anchor = useSyncExternalStore(toastAnchor.subscribe, toastAnchor.get);
  const tabInset = useSyncExternalStore(toastAnchor.subscribe, toastAnchor.getInset);
  const reducedMotion = useReducedMotion();
  const largeText = useLargeText();
  const [active, setActive] = useState<Active | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextId = useRef(0);
  const screenReader = useRef(false);
  const acted = useRef<number | null>(null);
  const opacity = useRef(new Animated.Value(1)).current;

  const clearTimer = useCallback((): void => {
    if (timer.current != null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const dismiss = useCallback((): void => {
    clearTimer();
    setActive(null);
  }, [clearTimer]);

  const show = useCallback(
    (spec: ToastSpec): void => {
      clearTimer();
      nextId.current += 1;
      const id = nextId.current;
      setActive({ ...spec, id });
      const ms = spec.durationMs ?? (screenReader.current ? TOAST_SCREEN_READER_MS : TOAST_MS);
      timer.current = setTimeout(() => {
        timer.current = null;
        setActive((current) => (current?.id === id ? null : current));
      }, ms);
      announce(spec.message);
    },
    [clearTimer],
  );

  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
      if (live) screenReader.current = enabled;
    });
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', (enabled) => {
      screenReader.current = enabled;
    });
    return () => {
      live = false;
      sub.remove();
    };
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const activeId = active?.id ?? null;
  useEffect(() => {
    if (activeId == null || reducedMotion) return;
    opacity.setValue(0);
    const fade = Animated.timing(opacity, {
      toValue: 1,
      duration: FADE_MS,
      useNativeDriver: true,
    });
    fade.start();
    return () => fade.stop();
  }, [activeId, reducedMotion, opacity]);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  const act = (toast: Active): void => {
    if (acted.current === toast.id) return;
    acted.current = toast.id;
    dismiss();
    toast.onAction?.();
  };

  // Android is edge-to-edge: the toast must clear the system navigation bar, and over a tab screen the
  // native tab bar too (the screen's bottom edge is the tab bar's top edge). On iOS the toast clears the
  // tab bar over a tab screen (the larger of the gap below the screen and the inset it sees) and the home
  // indicator elsewhere (the bottom safe-area inset).
  const gap = anchor !== null && hostBottom !== null ? Math.max(0, hostBottom - anchor) : null;
  const lift =
    Platform.OS === 'android'
      ? (gap ?? bottomInset)
      : anchor !== null
        ? Math.max(gap ?? 0, tabInset)
        : bottomInset;

  const { colors } = theme;
  const hasAction = active?.onAction != null;

  const toastView =
    active == null ? null : (
      <Animated.View
        testID="toast"
        style={{
          position: 'absolute',
          left: SIDE_MARGIN,
          right: SIDE_MARGIN,
          bottom: bottomOffset + lift,
          opacity: reducedMotion ? 1 : opacity,
          flexDirection: largeText ? 'column' : 'row',
          alignItems: largeText ? 'stretch' : 'center',
          gap: theme.space[3],
          paddingVertical: theme.space[3],
          paddingHorizontal: theme.space[4],
          borderRadius: theme.radius.field,
          backgroundColor: colors.ink,
        }}
      >
        <View style={{ flex: largeText ? undefined : 1 }}>
          <AppText
            tone="onAccent"
            accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
          >
            {active.message}
          </AppText>
        </View>
        {hasAction ? (
          <Pressable
            testID="toast-action"
            accessibilityRole="button"
            accessibilityLabel={active.actionLabel ?? COPY.undo}
            onPress={() => act(active)}
            style={({ pressed }) => ({
              alignSelf: largeText ? 'flex-end' : 'center',
              minHeight: theme.hit,
              minWidth: theme.hit,
              justifyContent: 'center',
              alignItems: 'center',
              paddingHorizontal: theme.space[3],
              borderRadius: theme.radius.full,
              borderWidth: 1.5,
              borderColor: colors.onAccent,
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <AppText tone="onAccent" style={{ fontFamily: fontFamilies.bodyBold }}>
              {active.actionLabel ?? COPY.undo}
            </AppText>
          </Pressable>
        ) : null}
      </Animated.View>
    );

  return (
    <ToastContext.Provider value={api}>
      <View
        testID="toast-host"
        ref={hostRef}
        style={{ flex: 1 }}
        onLayout={() => {
          hostRef.current?.measureInWindow((_x, y, _w, h) => {
            if (h > 0) setHostBottom(y + h);
          });
        }}
      >
        {children}
        {active != null ? (
          Platform.OS === 'ios' ? (
            // A native fullScreenModal or formSheet is drawn above the root view, which would hide the toast.
            // The overlay is a window level view above those presentations. It is not an accessibility
            // modal (VoiceOver keeps reaching the screen below) and it passes touches outside the toast.
            <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
              {toastView}
            </FullWindowOverlay>
          ) : (
            toastView
          )
        ) : null}
      </View>
    </ToastContext.Provider>
  );
}
