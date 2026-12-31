// The native header each screen declares on iOS (owner decision, 2026-12-23): the system toolbar draws
// the buttons, which are glass on iOS 26 and plain bar buttons before it (the iOS 18 classic fallback),
// with a centred title. This is the pure description; `NativeHeader.tsx` turns it into expo-router's
// `Stack.Toolbar` items. Android keeps its in-page Material headers, so it declares nothing.
//
// Save sits in the header on iOS. That keeps it reachable with the keyboard up and at 200 percent text
// (the header does not move or grow), so the pinned bottom Save is dropped there.

import { Platform } from 'react-native';
import { COPY } from '../ideas/copy';
import { COPY as PAIRING_COPY } from '../pairing/copy';

export type HeaderScreen = 'ideas' | 'new' | 'edit' | 'labels' | 'starter' | 'pairing';
export type HeaderItemId = 'close' | 'save' | 'done' | 'add' | 'starter' | 'us';

export type HeaderItem = {
  id: HeaderItemId;
  /** The words: the button text, or the spoken name when there is a symbol. */
  label: string;
  /** An SF Symbol; without one the button shows `label`. */
  symbol?: 'xmark' | 'plus' | 'sparkles' | 'person.2' | 'person.2.fill';
  /** The tinted (navy, or yellow in dark) pill: the one main action of a screen. */
  prominent: boolean;
  disabled: boolean;
  testID: string;
};

export type HeaderSpec = {
  title: string;
  /** Lets a test find the title of a screen that names it; the real header ignores it. */
  titleTestID?: string;
  /** The big title that collapses on scroll (the Ideas list). */
  largeTitle: boolean;
  left: HeaderItem[];
  right: HeaderItem[];
};

export type HeaderOptions = {
  /** Ideas: adding is allowed (`capabilities().canAdd`). */
  canAdd?: boolean;
  /** Ideas: show the Starter ideas action (cards remain, and the list is not empty). */
  starter?: boolean;
  /** Ideas: the Us button; `attention` fills its symbol and changes its spoken name (never the dot alone). */
  us?: { attention: boolean };
  /** The forms: false when the idea opens as a view with no Save. */
  canSave?: boolean;
  /** The forms: Save is busy or the copy is read-only. */
  saveDisabled?: boolean;
  /** The pairing steps: the step's title, empty for none. */
  title?: string;
};

const close: HeaderItem = {
  id: 'close',
  label: COPY.extra.closeForm,
  symbol: 'xmark',
  prominent: false,
  disabled: false,
  testID: 'form-close',
};

const pairingClose: HeaderItem = {
  id: 'close',
  label: PAIRING_COPY.extra.close,
  symbol: 'xmark',
  prominent: false,
  disabled: false,
  testID: 'pairing-close',
};

function done(testID: string): HeaderItem {
  return { id: 'done', label: COPY.done, prominent: false, disabled: false, testID };
}

function form(title: string, o: HeaderOptions): HeaderSpec {
  const save: HeaderItem = {
    id: 'save',
    label: COPY.form.save,
    prominent: true,
    disabled: o.saveDisabled ?? false,
    testID: 'form-save',
  };
  return { title, largeTitle: false, left: [close], right: o.canSave === false ? [] : [save] };
}

/** The header of a screen, or null where the screen draws its own (Android). */
export function nativeHeader(
  screen: HeaderScreen,
  platform: string = Platform.OS,
  o: HeaderOptions = {},
): HeaderSpec | null {
  if (platform !== 'ios') return null;
  switch (screen) {
    case 'ideas':
      return {
        title: COPY.list.title,
        largeTitle: true,
        left: [],
        right: [
          ...(o.us !== undefined
            ? [
                {
                  id: 'us' as const,
                  label: o.us.attention
                    ? PAIRING_COPY.extra.usNeedsAttention
                    : PAIRING_COPY.extra.usTitle,
                  symbol: o.us.attention ? ('person.2.fill' as const) : ('person.2' as const),
                  prominent: false,
                  disabled: false,
                  testID: 'us-button',
                },
              ]
            : []),
          ...(o.starter === true
            ? [
                {
                  id: 'starter' as const,
                  label: COPY.starter.title,
                  symbol: 'sparkles' as const,
                  prominent: false,
                  disabled: false,
                  testID: 'starter-link',
                },
              ]
            : []),
          ...(o.canAdd === true
            ? [
                {
                  id: 'add' as const,
                  label: COPY.extra.addIdeaShort,
                  symbol: 'plus' as const,
                  prominent: false,
                  disabled: false,
                  testID: 'add-idea',
                },
              ]
            : []),
        ],
      };
    case 'new':
      return form(COPY.form.newTitle, o);
    case 'edit':
      return form(COPY.extra.editTitle, o);
    case 'labels':
      return { title: COPY.labels.title, largeTitle: false, left: [], right: [done('form-close')] };
    case 'pairing':
      return {
        title: o.title ?? '',
        titleTestID: 'pairing-title',
        largeTitle: false,
        left: [pairingClose],
        right: [],
      };
    case 'starter':
      return {
        title: COPY.starter.title,
        largeTitle: false,
        left: [],
        right: [done('starter-done')],
      };
  }
}
