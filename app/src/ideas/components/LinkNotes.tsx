// "Add a link or notes": one collapsed row that reveals the Link and Notes fields (ideas-screens
// design 6.4). It holds no form state: the route owns the text and passes it in. A link is tappable
// only when it is an http or https address, and it opens in the system browser. Nothing is fetched.

import { useEffect, useState, type ReactElement } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { announce } from '../../ui/feedback';
import { TextField } from '../../ui/TextField';
import { COPY } from '../copy';
import { isWebLink } from '../form-model';

export type LinkNotesProps = {
  link: string;
  notes: string;
  linkError?: string;
  notesError?: string;
  onLink: (value: string) => void;
  onNotes: (value: string) => void;
  /** The fields show their text and take no input. */
  readOnly?: boolean;
};

export function LinkNotes(p: LinkNotesProps): ReactElement {
  const theme = useTheme();
  const { colors } = theme;
  // Open from the start when there is already something in it, so a saved link or a restored draft
  // is never hidden; an error on either field opens it too, so the message is next to its cause.
  const [open, setOpen] = useState(p.link !== '' || p.notes !== '');
  const [openFailed, setOpenFailed] = useState(false);
  // Counts failures, so a second failure in a row is announced again even though `openFailed` never
  // looked false in between (a failed press clears it and fails in the same batch).
  const [failures, setFailures] = useState(0);
  // An error on either field holds the row open. The toggle says so (disabled, still expanded) and
  // the open state follows, so the fields do not fold away the moment the error clears.
  const forced = p.linkError !== undefined || p.notesError !== undefined;
  const shown = open || forced;
  useEffect(() => {
    if (forced) setOpen(true);
  }, [forced]);
  // iOS ignores `accessibilityLiveRegion`, so a failed open is also announced by hand (Android reads
  // the live region; `announce` does nothing there, so nothing is said twice). Same as FormNotice.
  useEffect(() => {
    if (failures > 0) announce(COPY.extra.linkOpenFailed);
  }, [failures]);
  const tappable = isWebLink(p.link) && p.linkError === undefined;

  const openLink = (): void => {
    setOpenFailed(false);
    const fail = (): void => {
      setOpenFailed(true);
      setFailures((n) => n + 1);
    };
    try {
      void Linking.openURL(p.link.trim()).then(undefined, fail);
    } catch {
      fail();
    }
  };

  return (
    <View style={{ gap: theme.space[3] }}>
      <Pressable
        testID="link-notes-row"
        accessibilityRole="button"
        accessibilityLabel={COPY.extra.addLinkNotes}
        accessibilityState={{ expanded: shown, disabled: forced }}
        disabled={forced}
        onPress={() => setOpen(!shown)}
        style={({ pressed }) => ({
          opacity: forced ? 0.55 : 1,
          minHeight: theme.hit,
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[2],
          borderRadius: theme.radius.field,
          borderWidth: 1.5,
          borderColor: colors.edge,
          backgroundColor: pressed ? colors.surface2 : colors.surface,
        })}
      >
        <View style={{ flex: 1 }}>
          <AppText style={{ fontFamily: fontFamilies.bodyBold }}>{COPY.extra.addLinkNotes}</AppText>
        </View>
        <View style={{ transform: [{ rotate: shown ? '90deg' : '0deg' }] }}>
          <Icon name="chevron-right" size={20} color={colors.ink} />
        </View>
      </Pressable>
      {shown ? (
        <View style={{ gap: theme.space[4] }}>
          <View style={{ gap: theme.space[2] }}>
            <TextField
              label={COPY.extra.linkLabel}
              value={p.link}
              onChangeText={(value) => {
                setOpenFailed(false);
                p.onLink(value);
              }}
              error={p.linkError}
              readOnly={p.readOnly}
              testID="link-input"
            />
            {tappable ? (
              <Button
                label={COPY.extra.openLink}
                icon="link"
                variant="quiet"
                onPress={openLink}
                testID="link-open"
              />
            ) : null}
            {openFailed ? (
              <View
                accessibilityLiveRegion="polite"
                style={{ flexDirection: 'row', gap: theme.space[2] }}
              >
                <Icon name="triangle-alert" size={18} color={colors.cut} />
                <View style={{ flex: 1 }}>
                  <AppText
                    variant="caption"
                    style={{ color: colors.cut, fontFamily: fontFamilies.bodySemi }}
                  >
                    {COPY.extra.linkOpenFailed}
                  </AppText>
                </View>
              </View>
            ) : null}
          </View>
          <TextField
            label={COPY.extra.notesLabel}
            value={p.notes}
            onChangeText={p.onNotes}
            error={p.notesError}
            readOnly={p.readOnly}
            multiline
            testID="notes-input"
          />
        </View>
      ) : null}
    </View>
  );
}
