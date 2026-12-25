// The other phone's name and model on the Allow, Yes/No and paired screens (design 6.2 and 9). Both are
// text the other phone chose, so they pass through `sanitisePeerText` before they are drawn: plain text,
// no control or bidirectional characters, clipped for display. A long press opens the full cleaned
// text in a modal dialog. The lines always wrap and never clip with a line limit (the sanitiser already
// caps the length at 40 and 60 code points, so the wrap is bounded, and the audit forbids `numberOfLines`).

import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type HostInstance,
} from 'react-native';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import { PEER_FALLBACK, PEER_MODEL_MAX, sanitisePeerText, type PeerText } from '../peer-text';

function shown(t: PeerText): string {
  return t.clipped ? `${t.text}${COPY.extra.ellipsis}` : t.text;
}

export function PeerCard(p: {
  /** Raw, untrusted. */
  name: string;
  /** Raw, untrusted; null when the model is not known. */
  model: string | null;
  /** Told when the long press opens the full text. */
  onLongPress?: () => void;
  /**
   * `stack` (the Us sheet): the name, then the model under it. `line` (Allow and the paired screen): one
   * line, "name, model"; `strong` draws it in the display face (Allow), otherwise it is quiet.
   */
  layout?: 'stack' | 'line';
  strong?: boolean;
}): ReactElement {
  const theme = useTheme();
  const win = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const cardRef = useRef<HostInstance>(null);
  const titleRef = useRef<HostInstance>(null);
  const wasOpen = useRef(false);

  const name = sanitisePeerText(p.name);
  const model = p.model === null ? null : sanitisePeerText(p.model, PEER_MODEL_MAX);
  // A model with nothing visible comes back as the name fallback, which is not a phone model, so the
  // line (and the accessible name's model part) is left out.
  const modelText = model !== null && model.full !== PEER_FALLBACK ? model : null;

  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    const node = findNodeHandle(open ? titleRef.current : cardRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, [open]);

  const accessibleName = modelText === null ? name.full : `${name.full}, ${modelText.full}`;
  const openFull = (): void => {
    setOpen(true);
    p.onLongPress?.();
  };

  return (
    <>
      <Pressable
        ref={cardRef}
        testID="peer-card"
        accessibilityRole="text"
        accessibilityLabel={accessibleName}
        accessibilityHint={COPY.extra.peerLongPressHint}
        accessibilityActions={[{ name: 'longpress' }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === 'longpress') openFull();
        }}
        onLongPress={openFull}
        style={({ pressed }) => ({
          minHeight: theme.hit,
          justifyContent: 'center',
          gap: theme.space[1],
          opacity: pressed ? 0.7 : 1,
        })}
      >
        {p.layout === 'line' ? (
          <AppText
            testID="peer-line"
            variant={p.strong === true ? 'title' : 'body'}
            tone={p.strong === true ? 'ink' : 'ink2'}
          >
            <AppText
              testID="peer-name"
              variant={p.strong === true ? 'title' : 'body'}
              tone={p.strong === true ? 'ink' : 'ink2'}
            >
              {shown(name)}
            </AppText>
            {modelText === null ? null : (
              <>
                {COPY.paired.phoneJoin}
                <AppText
                  testID="peer-model"
                  variant={p.strong === true ? 'title' : 'body'}
                  tone={p.strong === true ? 'ink' : 'ink2'}
                >
                  {shown(modelText)}
                </AppText>
              </>
            )}
          </AppText>
        ) : (
          <>
            <AppText testID="peer-name" style={{ fontFamily: fontFamilies.bodyBold }}>
              {shown(name)}
            </AppText>
            {modelText === null ? null : (
              <AppText testID="peer-model" tone="ink2">
                {shown(modelText)}
              </AppText>
            )}
          </>
        )}
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="none"
        statusBarTranslucent
        onRequestClose={() => setOpen(false)}
      >
        <View
          style={[
            StyleSheet.absoluteFill,
            {
              justifyContent: 'center',
              padding: theme.space[4],
              backgroundColor: 'rgba(0,0,0,0.5)',
            },
          ]}
        >
          <View
            testID="peer-dialog"
            role="alertdialog"
            accessibilityViewIsModal
            accessibilityLabel={COPY.extra.peerFullTitle}
            onAccessibilityEscape={() => setOpen(false)}
            style={{
              maxHeight: win.height * 0.8,
              gap: theme.space[3],
              padding: theme.space[4],
              borderRadius: theme.radius.card,
              backgroundColor: theme.colors.cardBg,
              borderWidth: 1,
              borderColor: theme.colors.line,
            }}
          >
            <View ref={titleRef} accessible accessibilityRole="header">
              <AppText style={{ fontFamily: fontFamilies.bodyBold }}>
                {COPY.extra.peerFullTitle}
              </AppText>
            </View>
            <ScrollView>
              <AppText testID="peer-dialog-name">{name.full}</AppText>
              {modelText === null ? null : (
                <AppText testID="peer-dialog-model" tone="ink2">
                  {modelText.full}
                </AppText>
              )}
            </ScrollView>
            <Button
              label={COPY.extra.close}
              variant="secondary"
              onPress={() => setOpen(false)}
              testID="peer-dialog-close"
            />
          </View>
        </View>
      </Modal>
    </>
  );
}
