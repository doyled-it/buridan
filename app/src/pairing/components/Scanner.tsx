// The joiner's camera scanner and its dark scan screen (design 7.3 and 9, plan Task 20).
//
// Secrets: what the camera reads is untrusted text, and a valid read is a one-time pairing secret. The
// text goes straight into `createScanGate().feed` and is never kept: not in state, props (other than the
// one `onCode` argument), logs, toasts or accessibility text. On the first valid read the camera is
// unmounted at once, a "Joining..." veil covers a blank preview, `onCode(bytes)` runs exactly once, and
// the bytes are zero-filled in a `finally` after it returns (the real `startJoining` also copies and
// wipes the caller's buffer itself). With `active` false (app backgrounded) nothing listens.
//
// The screen is dark in both themes on purpose: a camera view is, and light text on a fixed dark ground
// keeps 4.5:1 whatever the phone's theme. Colours here are fixed constants, not theme tokens.

import { CameraView } from 'expo-camera';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ActivityIndicator, Platform, Pressable, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { announce } from '../../ui/feedback';
import { COPY } from '../copy';
import { createScanGate, type ScanGate } from '../scan-model';

/** The scan screen's fixed ground and text: 17:1 and 15:1 contrast, in light and dark alike. */
export const SCANNER_COLORS = {
  ground: '#0b1220',
  text: '#f9fafd',
  pill: '#1f2b45',
  frame: '#f9fafd',
} as const;

/** How long the "not a Buridan code" toast stays up. */
const TOAST_MS = 6000;
/** The viewfinder frame's side, corner arm length and stroke. */
const FRAME_SIZE = 240;
const ARM = 36;
const STROKE = 4;

const BARCODE_SETTINGS = { barcodeTypes: ['qr' as const] };

function Corner(p: { top: boolean; left: boolean }): ReactElement {
  const edge = (on: boolean): number => (on ? STROKE : 0);
  return (
    <View
      style={{
        position: 'absolute',
        width: ARM,
        height: ARM,
        [p.top ? 'top' : 'bottom']: 0,
        [p.left ? 'left' : 'right']: 0,
        borderColor: SCANNER_COLORS.frame,
        borderTopWidth: edge(p.top),
        borderBottomWidth: edge(!p.top),
        borderLeftWidth: edge(p.left),
        borderRightWidth: edge(!p.left),
        borderRadius: 6,
      }}
    />
  );
}

export function Scanner(p: {
  /** The 84 payload bytes of a valid code, once. Zero-filled after this returns: copy to keep. */
  onCode: (bytes: Uint8Array) => void;
  /** A run of wrong codes lasted past the gate's 3 s. */
  onWrongCode: () => void;
  /** False while the app is in the background: the camera idles and no read is accepted. */
  active: boolean;
  /** The close control; the route goes back to the screen it came from. */
  onClose: () => void;
}): ReactElement {
  const theme = useTheme();
  const gate = useRef<ScanGate | null>(null);
  if (gate.current === null) gate.current = createScanGate();
  const done = useRef(false);
  const spoken = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [joining, setJoining] = useState(false);
  const [toast, setToast] = useState(false);
  const latest = useRef(p);
  latest.current = p;

  useEffect(
    () => () => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current);
      gate.current?.reset();
    },
    [],
  );

  const onBarcodeScanned = useCallback((result: { data: string }): void => {
    if (done.current) return;
    const r = (gate.current as ScanGate).feed(result.data, Date.now());
    if (r.kind === 'none') return;
    if (r.kind === 'wrong_code') {
      setToast(true);
      if (toastTimer.current !== null) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => {
        toastTimer.current = null;
        setToast(false);
      }, TOAST_MS);
      // Spoken once per scan; the live region on Android and the text stay for the rest.
      if (!spoken.current) {
        spoken.current = true;
        announce(COPY.scan.notBuridan);
      }
      latest.current.onWrongCode();
      return;
    }
    done.current = true;
    setToast(false);
    setJoining(true);
    announce(COPY.scan.codeFound);
    const bytes = r.bytes;
    try {
      latest.current.onCode(bytes);
    } finally {
      bytes.fill(0);
    }
  }, []);

  const hit = theme.hit;
  return (
    <SafeAreaView
      testID="scanner"
      edges={['top', 'bottom']}
      style={{ flex: 1, backgroundColor: SCANNER_COLORS.ground }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[2],
        }}
      >
        <View style={{ flex: 1 }}>
          <AppText
            variant="title"
            accessibilityRole="header"
            style={{ color: SCANNER_COLORS.text }}
          >
            {COPY.scan.title}
          </AppText>
        </View>
        <Pressable
          testID="scanner-close"
          accessibilityRole="button"
          accessibilityLabel={COPY.extra.close}
          onPress={p.onClose}
          style={({ pressed }) => ({
            minHeight: hit,
            minWidth: hit,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: theme.radius.full,
            backgroundColor: pressed ? SCANNER_COLORS.pill : 'transparent',
          })}
        >
          <Icon name="x" size={24} color={SCANNER_COLORS.text} />
        </Pressable>
      </View>

      <View style={{ flex: 1, minHeight: 160, overflow: 'hidden' }}>
        {joining ? null : (
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            mode="picture"
            mute
            enableTorch={false}
            active={p.active}
            barcodeScannerSettings={BARCODE_SETTINGS}
            onBarcodeScanned={p.active ? onBarcodeScanned : undefined}
          />
        )}
        <View
          pointerEvents="none"
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={{ ...fillStyle, alignItems: 'center', justifyContent: 'center' }}
        >
          <View testID="scanner-frame" style={{ width: FRAME_SIZE, height: FRAME_SIZE }}>
            <Corner top left />
            <Corner top left={false} />
            <Corner top={false} left />
            <Corner top={false} left={false} />
          </View>
        </View>
        {joining ? (
          <View
            testID="scanner-veil"
            style={{
              ...fillStyle,
              backgroundColor: SCANNER_COLORS.ground,
              alignItems: 'center',
              justifyContent: 'center',
              gap: theme.space[3],
            }}
          >
            <ActivityIndicator color={SCANNER_COLORS.text} />
            <AppText
              variant="title"
              accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
              style={{ color: SCANNER_COLORS.text }}
            >
              {COPY.scan.joining}
            </AppText>
          </View>
        ) : null}
        {toast ? (
          <View
            testID="scanner-toast"
            style={{
              position: 'absolute',
              left: theme.space[4],
              right: theme.space[4],
              bottom: theme.space[3],
              padding: theme.space[3],
              borderRadius: theme.radius.field,
              backgroundColor: SCANNER_COLORS.pill,
            }}
          >
            <AppText
              accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
              style={{ color: SCANNER_COLORS.text, textAlign: 'center' }}
            >
              {COPY.scan.notBuridan}
            </AppText>
          </View>
        ) : null}
      </View>

      <View
        style={{
          alignItems: 'center',
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[4],
        }}
      >
        <AppText
          testID="scanner-instruction"
          style={{ color: SCANNER_COLORS.text, textAlign: 'center' }}
        >
          {COPY.scan.instruction}
        </AppText>
        <View
          testID="scanner-pill"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space[2],
            paddingVertical: theme.space[2],
            paddingHorizontal: theme.space[3],
            borderRadius: theme.radius.full,
            backgroundColor: SCANNER_COLORS.pill,
          }}
        >
          <Icon name="camera" size={18} color={SCANNER_COLORS.text} />
          <AppText variant="small" style={{ color: SCANNER_COLORS.text, flexShrink: 1 }}>
            {COPY.extra.cameraPill}
          </AppText>
        </View>
      </View>
    </SafeAreaView>
  );
}

const fillStyle = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;
