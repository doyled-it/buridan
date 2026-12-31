// Task 33: the accessibility and reduced motion audit over the pairing screens. Every view the pairing
// plan names is rendered in light and dark, at font scale 1 and 2, with reduced motion on and off and on
// both platforms' touch minimums, and `auditTree` reads the result (the helpers and their blind spots are
// in ./helpers.ts). It mirrors the ideas suite (./screens.test.tsx) and reuses its helpers.
//
// What a jest tree cannot show is listed in the task report as owed to the phones: TalkBack and
// VoiceOver reading order and spoken text, the focus move into each prompt and back out, the real
// camera preview, and real font scaling (jest only reports a number).

import type { ReactElement } from 'react';
import { AccessibilityInfo, Animated, AppState, Platform, StyleSheet, View } from 'react-native';
import ReactNative from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { QR_LEN } from '@buridan/core';
import type { SqlDb, SqlParam, SqlTx, SyncUiNotice } from '@buridan/core';
import Earlier from '../../src/app/earlier';
import Ended from '../../src/app/ended';
import Invite from '../../src/app/pair/invite';
import Join from '../../src/app/pair/join';
import Recovery from '../../src/app/recovery';
import Us from '../../src/app/us';
import { ICON_NAMES } from '../../src/icons/icon-data';
import { COPY } from '../../src/pairing/copy';
import { Countdown } from '../../src/pairing/components/Countdown';
import { SCANNER_COLORS, Scanner } from '../../src/pairing/components/Scanner';
import { SpaceBanner } from '../../src/pairing/components/SpaceBanner';
import { qrTileSize, QR_MAX_SIZE } from '../../src/pairing/components/QrTile';
import { peerNameInline } from '../../src/pairing/peer-display';
import { PairingProvider } from '../../src/pairing/pairing-port';
import { PEER_NAME_MAX } from '../../src/pairing/peer-text';
import type { BootState } from '../../src/runtime/app-session';
import type { Launch } from '../../src/runtime/launch';
import type { PairingFailure, PairingView } from '../../src/runtime/pairing-session';
import { LaunchProvider } from '../../src/runtime/session-context';
import { colors } from '../../src/theme/colors.generated';
import { contrastRatio } from '../../src/theme/contrast';
import { ThemeProvider } from '../../src/theme/theme';
import * as tokens from '../../src/theme/tokens';
import { ToastHost } from '../../src/ui/ToastHost';
import { NodeSqlDb } from '../runtime/session-fixtures';
import { createFakePairing } from '../support/fake-pairing';
import type { FakePairing } from '../support/fake-pairing';
import { createFakeSession, modelWith, PARTNER_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';
import { auditTree, iconOnlyButtons } from './helpers';
import type { AuditNode } from './helpers';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

// The camera, with a permission the scene sets before it renders.
type Resp = { status: string; granted: boolean; canAskAgain: boolean; expires: string };
const mockCameraPerm: { current: Resp } = {
  current: { status: 'granted', granted: true, canAskAgain: true, expires: 'never' },
};
jest.mock('expo-camera', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    CameraView: () => R.createElement(V, { testID: 'camera-view' }),
    useCameraPermissions: () => [
      mockCameraPerm.current,
      jest.fn(() => Promise.resolve(null)),
      jest.fn(),
    ],
  };
});

const mockBack = jest.fn();
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({
      back: mockBack,
      push: jest.fn(),
      replace: jest.fn(),
      dismissTo: jest.fn(),
      setParams: jest.fn(),
    }),
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ setOptions: jest.fn() }),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

type Scheme = 'light' | 'dark';
type Os = 'ios' | 'android';
type Env = { scheme: Scheme; scale: 1 | 2; reduced: boolean; os: Os };

const realOS = Platform.OS;
const realVersion = Platform.Version;
const realHit = tokens.hit;

/** A 120 code point name: 24 family emoji (man, ZWJ, woman, ZWJ, girl), written as code points. */
const FAMILY = String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
const LONG_NAME = FAMILY.repeat(24);

function setPlatform(os: Os): void {
  Platform.OS = os;
  Object.defineProperty(Platform, 'Version', {
    value: os === 'ios' ? '18.0' : '15',
    configurable: true,
  });
  // `hit` is read once when tokens load; the theme copies it, so move it with the platform.
  (tokens as { hit: number }).hit = os === 'ios' ? 44 : 48;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCameraPerm.current = {
    status: 'granted',
    granted: true,
    canAskAgain: true,
    expires: 'never',
  };
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
  jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(undefined);
});

afterEach(() => {
  restoreFontScale();
  Platform.OS = realOS;
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
  (tokens as { hit: number }).hit = realHit;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// -- data ----------------------------------------------------------------------------------------

/** Just the statements the alarm memory issues; its rows live as long as the object. */
function alarmDb(): SqlDb {
  const rows = new Set<string>();
  const tx: SqlTx = {
    async run(sql: string, params: SqlParam[] = []): Promise<void> {
      if (/^\s*INSERT\b.*alarm_seen/i.test(sql))
        rows.add(`${String(params[0])}|${String(params[1])}`);
    },
    async all<T>(_sql: string, params: SqlParam[] = []): Promise<T[]> {
      return (rows.has(`${String(params[0])}|${String(params[1])}`) ? [{ one: 1 }] : []) as T[];
    },
  };
  return { run: tx.run, all: tx.all, async exec() {}, transaction: (fn) => fn(tx) };
}

function qrBytes(seed: number): Uint8Array {
  return Uint8Array.from({ length: QR_LEN }, (_, i) => (i * 7 + seed * 31 + 3) & 0xff);
}

const DEC_3 = Date.UTC(2026, 11, 3, 12, 0, 0);
const ideasModel = (n: number) =>
  modelWith((w) =>
    Array.from({ length: n }, (_, i) => w.ideaCreate(DEC_3 + i, 'eat', { name: `Idea ${i}` })),
  );

function qrView(seed = 1, notice?: 'join_attempt_failed' | 'connection_problem'): PairingView {
  const v: PairingView = {
    kind: 'qr',
    qr: qrBytes(seed),
    expiresAtMs: BigInt(Date.now() + 120_000),
  };
  if (notice !== undefined) v.notice = notice;
  return v;
}

const INVITER_REASONS: PairingFailure[] = [
  'aborted',
  'second_party_alarm',
  'pairing_did_not_finish',
  'relay_refused',
  'internal_error',
  'not_available',
];
const JOINER_REASONS: PairingFailure[] = [
  'bad_qr',
  'relay_refused',
  'aborted',
  'expired',
  'welcome_rejected',
  'welcome_timeout',
  'gave_up',
  'restart',
  'not_available',
];

type BannerKind =
  | 'cannot_reach'
  | 'not_reaching_partner'
  | 'relay_unproven_end'
  | 'relay_unproven_end_clock'
  | 'ended_self'
  | 'ended_partner'
  | 'read_only';
const BANNER_KINDS: BannerKind[] = [
  'cannot_reach',
  'not_reaching_partner',
  'relay_unproven_end',
  'relay_unproven_end_clock',
  'ended_self',
  'ended_partner',
  'read_only',
];

function bannerSession(kind: BannerKind): FakeSession {
  const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
  if (kind === 'cannot_reach') {
    fake.setBanner('cannot_reach');
    fake.setUnreachableSince(BigInt(DEC_3));
  } else if (kind === 'not_reaching_partner') {
    fake.setBanner('not_reaching_partner');
  } else if (kind === 'relay_unproven_end' || kind === 'relay_unproven_end_clock') {
    fake.setBanner(kind);
  } else if (kind === 'read_only') {
    fake.setMode('readonly');
  } else {
    fake.setMode('readonly');
    fake.setEnded({
      model: ideasModel(3),
      endedAtMs: BigInt(DEC_3),
      by: kind === 'ended_self' ? 'self' : 'partner',
    });
  }
  return fake;
}

const ALL_NOTICES: SyncUiNotice[] = [
  { code: 'update_required' },
  { code: 'storage_failed' },
  { code: 'write_too_large' },
  { code: 'write_conflict' },
  { code: 'bad_item', device: PARTNER_DEVICE },
  { code: 'internal_error' },
  { code: 'quota_full' },
  { code: 'delivery_stalled', device: PARTNER_DEVICE },
  { code: 'clock_skew' },
];

// -- scenes --------------------------------------------------------------------------------------

type Visit = (name: string, tree: AuditNode) => void;

type Opts = {
  fake?: FakeSession;
  pairing?: FakePairing;
  db?: SqlDb;
  /** Runs inside `act` after the first render: emit pairing views, change the app state. */
  drive?: (pairing: FakePairing) => Promise<void> | void;
  /** Throws unless the scene really shows the view it names (a scene that fails to reach it is a bug). */
  check?: () => void;
  /** Runs after the first visit; the tree is visited again afterwards as `<name> (after)`. */
  poke?: () => Promise<void>;
};

function app(env: Env, node: ReactElement, pairing: FakePairing, db: SqlDb): ReactElement {
  return (
    <LaunchProvider value={{ openNamedDb: () => Promise.resolve(db) } as unknown as Launch}>
      <ThemeProvider scheme={env.scheme}>
        <ToastHost>
          <PairingProvider port={pairing}>{node}</PairingProvider>
        </ToastHost>
      </ThemeProvider>
    </LaunchProvider>
  );
}

async function show(
  env: Env,
  name: string,
  visit: Visit,
  ui: ReactElement,
  o: Opts = {},
): Promise<void> {
  const pairing = o.pairing ?? createFakePairing();
  const view = await renderWithSession(
    app(env, ui, pairing, o.db ?? alarmDb()),
    o.fake ?? createFakeSession(),
  );
  await act(async () => {});
  if (o.drive !== undefined) {
    await act(async () => {
      await o.drive?.(pairing);
    });
  }
  (o.check ?? EXPECT[name])?.();
  visit(name, screen.container);
  if (o.poke !== undefined) {
    await o.poke();
    visit(`${name} (after)`, screen.container);
  }
  await view.unmount();
}

const byId = (id: string): void => {
  if (screen.queryByTestId(id, { includeHiddenElements: true }) === null)
    throw new Error(`no #${id}`);
};
const byText = (text: string): void => {
  if (screen.queryByText(text) === null) throw new Error(`no text "${text}"`);
};
const byButton = (name: string): void => {
  if (screen.queryByRole('button', { name }) === null) throw new Error(`no button "${name}"`);
};

// What each scene must really be showing, so a scene that never reaches its view fails loudly instead of
// auditing the wrong screen. Keyed by the name the scene gives `show`.
const EXPECT: Record<string, () => void> = {
  'invite starting': () => byText(COPY.extra.starting),
  'invite qr': () => byId('qr-path'),
  'invite qr join_attempt_failed': () => {
    byId('qr-path');
    byId('invite-notice');
  },
  'invite qr connection_problem': () => {
    byId('qr-path');
    byButton(COPY.pairingNotices.tryAgain);
  },
  'invite expired': () => {
    byId('qr-veil');
    byButton(COPY.invite.showNewCode);
  },
  'invite blank': () => {
    byId('qr-tile');
    if (screen.queryByTestId('qr-path', { includeHiddenElements: true }) !== null)
      throw new Error('a blank tile drew the code');
  },
  allow: () => byId('allow-button'),
  'allow then ran out': () => byId('allow-button'),
  'allow then ran out (after)': () => byId('ran-out-notice'),
  'allow long name': () => byId('allow-button'),
  confirm: () => byId('yes-button'),
  confirming: () => byText(COPY.check.waiting),
  'inviter paired': () => byButton(COPY.paired.seeList),
  prescan: () => byId('prescan-panel'),
  permission: () => byId('permission-panel'),
  'scan granted': () => byId('scanner'),
  'scan denied': () => byText(COPY.extra.permissionDenied),
  'scan denied_blocked': () => byText(COPY.extra.permissionSettings),
  waiting: () => byId('waiting-heading'),
  check: () => byId('check-heading'),
  'joiner paired': () => byButton(COPY.paired.seeList),
  'us solo': () => byButton(COPY.us.invite),
  'us paired': () => byButton(COPY.us.leave),
  'us paired earlier': () => byText(COPY.us.earlier),
  'us readonly': () => byId('us-body'),
  'us notices': () => byId('us-notice-clock_skew'),
  'alarm sheet (after)': () => byId('alarm-sheet'),
  'leave dialog (after)': () => byId('leave-dialog'),
  'new space dialog (after)': () => byId('new-space-dialog'),
  'banner cannot_reach': () => byId('space-banner'),
  'banner not_reaching_partner': () => byId('space-banner'),
  'banner relay_unproven_end': () => byId('space-banner'),
  'banner relay_unproven_end_clock': () => byId('space-banner'),
  'banner ended_self': () => byButton(COPY.ended.deleteCopy),
  'banner ended_partner': () => byButton(COPY.ended.deleteCopy),
  'banner read_only': () => byId('read-only-notice'),
  'ended by self': () => byButton(COPY.ended.deleteCopy),
  'ended by partner': () => byButton(COPY.ended.deleteCopy),
  earlier: () => byId('earlier-add-all'),
};
for (const r of INVITER_REASONS) EXPECT[`inviter startover ${r}`] = () => byId('startover-message');
for (const r of JOINER_REASONS) EXPECT[`joiner startover ${r}`] = () => byId('startover-message');
for (const [boot, rec] of [
  ['keys_unreadable', 'unrecorded'],
  ['lost_keys', 'unrecorded'],
  ['mismatch', 'unrecorded'],
  ['keys_present_db_empty', 'recorded'],
])
  EXPECT[`recovery ${boot} ${rec}`] = () => byId('recovery-title');

type Scene = { name: string; run: (env: Env, visit: Visit) => Promise<void> };

const press = (name: string): Promise<unknown> =>
  fireEvent.press(screen.getByRole('button', { name }));

function joinScene(
  name: string,
  perm: Resp,
  views: PairingView[],
  o: { ideas?: number } = {},
): Scene {
  return {
    name,
    run: async (env, visit) => {
      mockCameraPerm.current = perm;
      const fake = createFakeSession();
      if (o.ideas !== undefined) {
        fake.loadSaved((w) =>
          Array.from({ length: o.ideas ?? 0 }, (_, i) =>
            w.ideaCreate(1000 + i, 'eat', { name: `Idea ${i}` }),
          ),
        );
      }
      await show(env, name, visit, <Join />, {
        fake,
        drive: (p) => {
          for (const v of views) p.emit(v);
        },
      });
    },
  };
}

const GRANTED: Resp = { status: 'granted', granted: true, canAskAgain: true, expires: 'never' };
const UNDETERMINED: Resp = {
  status: 'undetermined',
  granted: false,
  canAskAgain: true,
  expires: 'never',
};
const DENIED: Resp = { status: 'denied', granted: false, canAskAgain: true, expires: 'never' };
const BLOCKED: Resp = { status: 'denied', granted: false, canAskAgain: false, expires: 'never' };

const SCENES: Scene[] = [
  // -- the inviter ------------------------------------------------------------------------------
  {
    name: 'invite starting',
    run: (env, visit) => show(env, 'invite starting', visit, <Invite />),
  },
  {
    name: 'invite qr',
    run: (env, visit) =>
      show(env, 'invite qr', visit, <Invite />, { drive: (p) => p.emit(qrView(1)) }),
  },
  {
    name: 'invite qr with notices',
    run: async (env, visit) => {
      await show(env, 'invite qr join_attempt_failed', visit, <Invite />, {
        drive: (p) => p.emit(qrView(1, 'join_attempt_failed')),
      });
      await show(env, 'invite qr connection_problem', visit, <Invite />, {
        drive: (p) => p.emit(qrView(1, 'connection_problem')),
      });
    },
  },
  {
    name: 'invite expired',
    run: (env, visit) =>
      show(env, 'invite expired', visit, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'expired' });
        },
      }),
  },
  {
    name: 'invite blank',
    run: async (env, visit) => {
      let handlers: ((s: 'active' | 'inactive' | 'background') => void)[] = [];
      jest.spyOn(AppState, 'addEventListener').mockImplementation(((
        _t: string,
        h: (s: 'active' | 'inactive' | 'background') => void,
      ) => {
        handlers.push(h);
        return { remove: () => (handlers = handlers.filter((x) => x !== h)) };
      }) as unknown as typeof AppState.addEventListener);
      await show(env, 'invite blank', visit, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          for (const h of [...handlers]) h('inactive');
        },
      });
    },
  },
  {
    name: 'allow',
    run: (env, visit) =>
      show(env, 'allow', visit, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'allow', name: 'Sam', model: 'Pixel 9' });
        },
      }),
  },
  {
    name: 'allow then ran out',
    run: async (env, visit) => {
      const pairing = createFakePairing();
      await show(env, 'allow then ran out', visit, <Invite />, {
        pairing,
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'allow', name: 'Sam', model: 'Pixel 9' });
        },
        poke: async () => {
          await press(COPY.allow.deny);
          await act(async () => {
            pairing.emit(qrView(2));
          });
        },
      });
    },
  },
  {
    name: 'allow with a long name',
    run: (env, visit) =>
      show(env, 'allow long name', visit, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'allow', name: LONG_NAME, model: 'Pixel 9' });
        },
      }),
  },
  {
    name: 'confirm',
    run: (env, visit) =>
      show(env, 'confirm', visit, <Invite />, {
        fake: createFakeSession({ selfName: 'Alex' }),
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'confirm', name: 'Sam', model: 'Pixel 9' });
        },
      }),
  },
  {
    name: 'confirming and paired (inviter)',
    run: async (env, visit) => {
      await show(env, 'confirming', visit, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'confirming' });
        },
      });
      await show(env, 'inviter paired', visit, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'paired', name: 'Sam', model: 'Pixel 9' });
        },
      });
    },
  },
  ...INVITER_REASONS.map((reason): Scene => ({
    name: `inviter startover ${reason}`,
    run: (env, visit) =>
      show(env, `inviter startover ${reason}`, visit, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'failed', reason });
        },
      }),
  })),

  // -- the joiner -------------------------------------------------------------------------------
  joinScene('prescan', UNDETERMINED, [], { ideas: 23 }),
  joinScene('permission', UNDETERMINED, []),
  joinScene('scan granted', GRANTED, []),
  joinScene('scan denied', DENIED, []),
  joinScene('scan denied_blocked', BLOCKED, []),
  joinScene('waiting', GRANTED, [{ kind: 'waiting' }]),
  joinScene('check', GRANTED, [{ kind: 'check', inviterName: 'Alex' }]),
  joinScene('joiner paired', GRANTED, [{ kind: 'paired', name: 'Alex', model: null }]),
  ...JOINER_REASONS.map((reason) =>
    joinScene(`joiner startover ${reason}`, GRANTED, [
      { kind: 'check', inviterName: 'Alex' },
      reason === 'welcome_rejected'
        ? { kind: 'failed', reason, welcomeCode: 'inviter_fp' }
        : { kind: 'failed', reason },
    ]),
  ),

  // -- the Us sheet, banners and notices --------------------------------------------------------
  {
    name: 'us solo',
    run: (env, visit) => show(env, 'us solo', visit, <Us />, { fake: createFakeSession() }),
  },
  {
    name: 'us paired',
    run: (env, visit) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setStatus('live');
      return show(env, 'us paired', visit, <Us />, { fake });
    },
  },
  {
    name: 'us paired with earlier ideas',
    run: (env, visit) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setSoloCopy(ideasModel(4));
      return show(env, 'us paired earlier', visit, <Us />, { fake });
    },
  },
  {
    name: 'us readonly',
    run: (env, visit) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setMode('readonly');
      fake.setEnded({ model: ideasModel(2), endedAtMs: BigInt(DEC_3), by: 'partner' });
      return show(env, 'us readonly', visit, <Us />, { fake });
    },
  },
  {
    name: 'us notices',
    run: (env, visit) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setNotices(ALL_NOTICES);
      return show(env, 'us notices', visit, <Us />, { fake });
    },
  },
  {
    name: 'alarm sheet',
    run: async (env, visit) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setNotices([{ code: 'equivocation', device: PARTNER_DEVICE }]);
      await show(env, 'alarm sheet', visit, <Us />, {
        fake,
        poke: async () => {
          // `show` rendered once; the sheet opens after the memory answers, so wait for it.
          await screen.findByTestId('alarm-sheet');
        },
      });
    },
  },
  {
    name: 'leave dialog',
    run: (env, visit) =>
      show(env, 'leave dialog', visit, <Us />, {
        fake: createFakeSession({ mode: 'paired', partnerName: 'Alex' }),
        poke: async () => {
          await press(COPY.us.leave);
          expect(screen.getByTestId('leave-dialog')).toBeTruthy();
        },
      }),
  },
  ...BANNER_KINDS.map((kind): Scene => ({
    name: `banner ${kind}`,
    run: (env, visit) =>
      show(env, `banner ${kind}`, visit, <SpaceBanner />, { fake: bannerSession(kind) }),
  })),
  {
    name: 'banner start a new space dialog',
    run: (env, visit) =>
      show(env, 'new space dialog', visit, <SpaceBanner />, {
        fake: bannerSession('cannot_reach'),
        poke: async () => {
          await press(COPY.extra.startNewSpace);
          expect(screen.getByTestId('new-space-dialog')).toBeTruthy();
        },
      }),
  },

  // -- ended, earlier, recovery -----------------------------------------------------------------
  ...(['self', 'partner'] as const).map((by): Scene => ({
    name: `ended by ${by}`,
    run: (env, visit) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setMode('readonly');
      fake.setEnded({ model: ideasModel(3), endedAtMs: BigInt(DEC_3), by });
      return show(env, `ended by ${by}`, visit, <Ended />, {
        fake,
        poke: async () => {
          await press(COPY.ended.deleteCopy);
        },
      });
    },
  })),
  {
    name: 'earlier',
    run: (env, visit) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setSoloCopy(ideasModel(5));
      return show(env, 'earlier', visit, <Earlier />, { fake, db: new NodeSqlDb() });
    },
  },
  ...(
    [
      ['keys_unreadable', false],
      ['lost_keys', false],
      ['mismatch', false],
      ['keys_present_db_empty', true],
    ] as [BootState, boolean][]
  ).map(([boot, recorded]): Scene => ({
    name: `recovery ${boot} ${recorded ? 'recorded' : 'unrecorded'}`,
    run: (env, visit) =>
      show(env, `recovery ${boot} ${recorded ? 'recorded' : 'unrecorded'}`, visit, <Recovery />, {
        fake: createFakeSession({
          boot,
          mode: boot === 'keys_present_db_empty' ? 'solo' : 'lost',
          oldListRecorded: recorded,
        }),
      }),
  })),
];

async function eachEnv(
  envs: Env[],
  body: (env: Env, scenes: (visit: Visit) => Promise<void>) => Promise<void>,
  only?: (scene: Scene) => boolean,
): Promise<void> {
  for (const env of envs) {
    jest.clearAllMocks();
    setPlatform(env.os);
    mockFontScale(env.scale);
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(env.reduced);
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
    await body(env, async (visit) => {
      for (const scene of SCENES) {
        if (only !== undefined && !only(scene)) continue;
        jest.clearAllMocks();
        mockCameraPerm.current = GRANTED;
        try {
          await scene.run(env, visit);
        } catch (e) {
          throw new Error(`scene "${scene.name}" (${tag(env)}) failed: ${String(e)}`, { cause: e });
        }
      }
    });
  }
}

const ALL_ENVS: Env[] = [];
for (const os of ['ios', 'android'] as const)
  for (const scheme of ['light', 'dark'] as const)
    for (const scale of [1, 2] as const)
      for (const reduced of [false, true]) ALL_ENVS.push({ os, scheme, scale, reduced });

const tag = (e: Env): string =>
  `${e.os} ${e.scheme} scale ${e.scale} reduced motion ${e.reduced ? 'on' : 'off'}`;

// -- tests ---------------------------------------------------------------------------------------

describe('pairing screens accessibility', () => {
  it('no screen has an audit violation', async () => {
    const found: string[] = [];
    let visited = 0;
    await eachEnv(ALL_ENVS, async (env, scenes) => {
      await scenes((name, tree) => {
        visited += 1;
        for (const v of auditTree(tree)) found.push(`[${tag(env)}] ${name}: ${v}`);
      });
    });
    expect(visited).toBeGreaterThan(SCENES.length * ALL_ENVS.length);
    // De-duplicated across environments so one defect reads once, with the first environment it hit.
    const seen = new Set<string>();
    const unique = found.filter((line) => {
      const key = line.replace(/^\[[^\]]*\] /, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    expect(unique).toEqual([]);
  }, 1_800_000);

  it('at scale 2 the invite hides the headline and keeps the tile and Cancel', async () => {
    const env: Env = { os: 'android', scheme: 'light', scale: 2, reduced: false };
    await eachEnv([env], async (e) => {
      await show(e, 'invite', () => undefined, <Invite />, {
        drive: (p) => p.emit(qrView(1)),
        poke: async () => {
          expect(screen.queryByText(COPY.extra.askToScan)).toBeNull();
          expect(screen.queryByText(COPY.extra.onTheirPhone)).toBeNull();
          const tile = screen.getByTestId('qr-tile');
          const size = StyleSheet.flatten(tile.props.style as never) as { width: number };
          // The tile is fixed in dp: the font scale does not change it.
          expect(size.width).toBe(qrTileSize(ReactNative.Dimensions.get('window').width));
          expect(size.width).toBeLessThanOrEqual(QR_MAX_SIZE);
          expect(screen.getByRole('button', { name: COPY.invite.cancel })).toBeTruthy();
          expect(screen.getByText(/^Expires in /)).toBeTruthy();
        },
      });
    });
    // At scale 1 both lines are there, so the hiding above is the large-text layout and not a bug.
    await eachEnv([{ ...env, scale: 1 }], async (e) => {
      await show(e, 'invite', () => undefined, <Invite />, {
        drive: (p) => p.emit(qrView(1)),
        poke: async () => {
          expect(screen.getByText(COPY.extra.askToScan)).toBeTruthy();
          expect(screen.getByText(COPY.extra.onTheirPhone)).toBeTruthy();
        },
      });
    });
  });

  it('a 120 code point emoji partner name wraps on allow, confirm and the Us sheet at scale 2', async () => {
    expect(Array.from(LONG_NAME)).toHaveLength(120);
    const env: Env = { os: 'android', scheme: 'light', scale: 2, reduced: false };
    const inline = peerNameInline(LONG_NAME).text;
    // The sanitiser keeps the name whole up to its limit and marks the clip with an ellipsis.
    expect(Array.from(inline).length).toBeGreaterThan(PEER_NAME_MAX - 1);
    await eachEnv([env], async (e) => {
      // Allow: the heading, the name on the card and the Allow button label.
      await show(e, 'allow', () => undefined, <Invite />, {
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'allow', name: LONG_NAME, model: 'Pixel 9' });
        },
        poke: async () => {
          expectWraps(screen.getByText(COPY.allow.heading(inline)));
          expectWraps(screen.getByTestId('peer-name'));
          expectWraps(screen.getByText(COPY.allow.allow(inline)));
          expect(auditTree(screen.container)).toEqual([]);
        },
      });
      // Confirm: the heading and the question carry the name.
      await show(e, 'confirm', () => undefined, <Invite />, {
        fake: createFakeSession({ selfName: 'Alex' }),
        drive: (p) => {
          p.emit(qrView(1));
          p.emit({ kind: 'confirm', name: LONG_NAME, model: 'Pixel 9' });
        },
        poke: async () => {
          expectWraps(screen.getByText(COPY.confirm.heading(inline)));
          expectWraps(screen.getByText(COPY.confirm.question(inline, 'Pixel 9')));
          expect(auditTree(screen.container)).toEqual([]);
        },
      });
      // The Us sheet: the partner's card.
      await show(e, 'us', () => undefined, <Us />, {
        fake: createFakeSession({ mode: 'paired', partnerName: LONG_NAME }),
        poke: async () => {
          expectWraps(screen.getByTestId('peer-name'));
          expect(auditTree(screen.container)).toEqual([]);
        },
      });
    });
  });

  // The one motion on these screens is the expired code's veil. With reduced motion it appears at once:
  // no timing and no spring starts anywhere, on any pairing view.
  it('with reduced motion no component starts an Animated timing or spring', async () => {
    const started: string[] = [];
    const realTiming = Animated.timing;
    const realSpring = Animated.spring;
    jest.spyOn(Animated, 'timing').mockImplementation((...a) => {
      started.push('timing');
      return realTiming(...a);
    });
    jest.spyOn(Animated, 'spring').mockImplementation((...a) => {
      started.push('spring');
      return realSpring(...a);
    });
    const envs = ALL_ENVS.filter((e) => e.reduced);
    let seen = 0;
    await eachEnv(envs, async (_env, scenes) => {
      await scenes(() => {
        seen += 1;
      });
    });
    expect(seen).toBeGreaterThan(0);
    expect(started).toEqual([]);

    // A code that is on screen and then expires, with the preference already known: the veil is there at
    // once and nothing is started.
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    const pairing = createFakePairing();
    const view = await renderWithSession(
      app(
        { os: 'android', scheme: 'light', scale: 1, reduced: true },
        <Invite />,
        pairing,
        alarmDb(),
      ),
    );
    await act(async () => {
      pairing.emit(qrView(1));
    });
    await act(async () => {
      pairing.emit({ kind: 'expired' });
    });
    expect(screen.getByTestId('qr-veil')).toBeTruthy();
    expect(started).toEqual([]);
    await view.unmount();
  }, 1_800_000);

  it('without reduced motion the veil of a shown code does start its timing (the check above can fail)', async () => {
    const started: string[] = [];
    const realTiming = Animated.timing;
    jest.spyOn(Animated, 'timing').mockImplementation((...a) => {
      started.push('timing');
      return realTiming(...a);
    });
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    const pairing = createFakePairing();
    const env: Env = { os: 'android', scheme: 'light', scale: 1, reduced: false };
    const view = await renderWithSession(app(env, <Invite />, pairing, alarmDb()));
    await act(async () => {
      pairing.emit(qrView(1));
    });
    expect(started).toEqual([]);
    await act(async () => {
      pairing.emit({ kind: 'expired' });
    });
    expect(started).toEqual(['timing']);
    await view.unmount();
  });

  it('every icon-only button has an accessibilityLabel', async () => {
    const used = new Map<string, Set<string>>();
    const unlabelled: string[] = [];
    await eachEnv(
      [
        { os: 'ios', scheme: 'light', scale: 1, reduced: false },
        { os: 'android', scheme: 'dark', scale: 1, reduced: false },
        { os: 'android', scheme: 'light', scale: 2, reduced: false },
      ],
      async (env, scenes) => {
        await scenes((name, tree) => {
          for (const b of iconOnlyButtons(tree)) {
            const given = b.node.props['accessibilityLabel'];
            if (typeof given !== 'string' || given.trim() === '') {
              unlabelled.push(
                `[${tag(env)}] ${name}: ${b.icons.join('+')} has no accessibilityLabel`,
              );
            }
            for (const icon of b.icons) {
              const labels = used.get(icon) ?? new Set<string>();
              labels.add(typeof given === 'string' ? given : '');
              used.set(icon, labels);
            }
          }
        });
      },
    );
    expect(unlabelled).toEqual([]);
    // Something was found (the close and scanner close controls), every drawing was recognised.
    expect(used.size).toBeGreaterThan(0);
    expect([...used.keys()].filter((k) => !(ICON_NAMES as readonly string[]).includes(k))).toEqual(
      [],
    );
  }, 1_800_000);

  it('the countdown announces exactly twice over a full 2 minutes', async () => {
    // The component alone, ticked every second for 2:05 as the invite route does.
    jest.useFakeTimers();
    const T0 = 1_800_000_000_000;
    jest.setSystemTime(T0);
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const deadline = T0 + 120_000;
    const tree = (now: number): ReactElement => (
      <ThemeProvider scheme="light">
        <Countdown
          deadlineMs={deadline}
          nowMs={now}
          label={COPY.invite.expiresIn}
          announceStart="start"
          announceThirty="thirty"
        />
      </ThemeProvider>
    );
    const view = await render(tree(T0));
    for (let s = 1; s <= 125; s += 1) await view.rerender(tree(T0 + s * 1000));
    expect(say.mock.calls.map((c) => c[0])).toEqual(['start', 'thirty']);
    await view.unmount();

    // The same through the invite route and both prompts, by the clock.
    for (const prompt of ['qr', 'allow', 'confirm'] as const) {
      say.mockClear();
      const pairing = createFakePairing();
      const route = await renderWithSession(
        app(
          { os: 'android', scheme: 'light', scale: 1, reduced: false },
          <Invite />,
          pairing,
          alarmDb(),
        ),
        createFakeSession({ selfName: 'Alex' }),
      );
      await act(async () => {
        pairing.emit(qrView(1));
        if (prompt === 'allow') pairing.emit({ kind: 'allow', name: 'Sam', model: 'Pixel 9' });
        if (prompt === 'confirm') pairing.emit({ kind: 'confirm', name: 'Sam', model: 'Pixel 9' });
      });
      for (let s = 0; s < 125; s += 1) {
        await act(async () => {
          jest.advanceTimersByTime(1000);
        });
      }
      const spoken = say.mock.calls.map((c) => String(c[0]));
      const expected =
        prompt === 'qr'
          ? [COPY.invite.expiresAnnounceStart, COPY.extra.expiresAnnounce30]
          : prompt === 'allow'
            ? [COPY.extra.requestExpiresAnnounceStart, COPY.extra.requestExpiresAnnounce30]
            : [COPY.extra.answerAnnounceStart, COPY.extra.answerAnnounce30];
      // Exactly the two countdown moments; anything else spoken is a notice, not the clock.
      expect(spoken.filter((t) => expected.includes(t))).toEqual(expected);
      if (prompt === 'qr') expect(spoken).toEqual(expected);
      await route.unmount();
    }
  });

  it('contrast pairs used by the veil, banners and the scanner pill pass 4.5 and 3 in both schemes', () => {
    // The veil is drawn on the fixed white of the tile with the light scheme's ink, in both schemes.
    const veil: [string, string, number, string][] = [
      [colors.light.ink, '#ffffff', 4.5, 'veil text on the tile'],
    ];
    // The scanner is fixed too: light text on a dark ground, a pill and a frame.
    const scanner: [string, string, number, string][] = [
      [SCANNER_COLORS.text, SCANNER_COLORS.ground, 4.5, 'scanner instruction'],
      [SCANNER_COLORS.text, SCANNER_COLORS.pill, 4.5, 'scanner pill text'],
      [SCANNER_COLORS.text, SCANNER_COLORS.pill, 3, 'scanner pill camera icon'],
      [SCANNER_COLORS.text, SCANNER_COLORS.ground, 3, 'scanner close icon'],
      [SCANNER_COLORS.frame, SCANNER_COLORS.ground, 3, 'scanner frame'],
      [SCANNER_COLORS.text, SCANNER_COLORS.ground, 4.5, 'joining text on the veil'],
      [SCANNER_COLORS.text, SCANNER_COLORS.pill, 4.5, 'wrong code toast'],
    ];
    const failing: string[] = [];
    for (const [fg, bg, min, where] of [...veil, ...scanner]) {
      const ratio = contrastRatio(fg, bg);
      if (ratio < min) failing.push(`${where}: ${ratio.toFixed(2)} < ${min}`);
    }
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      // [foreground, background, minimum, where it is used]
      const pairs: [string, string, number, string][] = [
        // SpaceBanner: surface2 card, ink text and icon, error line in `cut`.
        [c.ink, c.surface2, 4.5, 'space banner text'],
        [c.ink, c.surface2, 3, 'space banner icon'],
        // The failure line is ink words beside a `cut` icon: `cut` on surface2 is 4.28 in dark, under 4.5.
        [c.ink, c.surface2, 4.5, 'space banner failure text'],
        [c.cut, c.surface2, 3, 'space banner failure icon'],
        // InviteNotice: surface2 card, small text, ink2 icon.
        [c.ink, c.surface2, 4.5, 'invite notice text'],
        [c.ink2, c.surface2, 3, 'invite notice icon'],
        // NoticeBanner on the Us sheet (screen ground): text, details, icons, action failure.
        [c.ink, c.bg, 4.5, 'notice text'],
        [c.ink2, c.bg, 4.5, 'notice details'],
        [c.ink, c.bg, 3, 'info notice icon'],
        [c.cut, c.bg, 3, 'alarm notice icon'],
        [c.cut, c.bg, 4.5, 'notice action failed text'],
        // Alarm sheet and dialogs: the card ground.
        [c.ink, c.cardBg, 4.5, 'alarm sheet text'],
        [c.cut, c.cardBg, 3, 'alarm sheet icon'],
        [c.ink2, c.cardBg, 4.5, 'peer model text on a card'],
        // The words around them.
        [c.ink, c.bg, 4.5, 'prompt heading'],
        [c.ink2, c.bg, 4.5, 'safety and timer sentences'],
        [c.cut, c.bg, 4.5, 'start over message'],
        [c.ink2, c.bg, 3, 'hourglass icon'],
        [c.onAccent, c.accent, 4.5, 'primary button label'],
        [c.accentText, c.bg, 4.5, 'quiet button label'],
        [c.ink, c.surface2, 4.5, 'secondary button label'],
      ];
      for (const [fg, bg, min, where] of pairs) {
        const ratio = contrastRatio(fg, bg);
        if (ratio < min) failing.push(`${scheme} ${where}: ${ratio.toFixed(2)} < ${min}`);
      }
    }
    expect(failing).toEqual([]);
  });

  it('the scan screen is dark in both themes', async () => {
    const grounds: string[] = [];
    const luminanceOf = (hex: string): number => contrastRatio(hex, '#000000');
    for (const scheme of ['light', 'dark'] as const) {
      await render(
        <ThemeProvider scheme={scheme}>
          <Scanner onCode={jest.fn()} onWrongCode={jest.fn()} active onClose={jest.fn()} />
        </ThemeProvider>,
      );
      const root = screen.getByTestId('scanner');
      const style = StyleSheet.flatten(root.props.style as never) as { backgroundColor: string };
      grounds.push(style.backgroundColor);
      // Far closer to black than to white, and light text on it.
      expect(luminanceOf(style.backgroundColor)).toBeLessThan(2);
      expect(contrastRatio(style.backgroundColor, '#ffffff')).toBeGreaterThan(15);
      expect(
        contrastRatio(
          style.backgroundColor,
          (
            StyleSheet.flatten(screen.getByTestId('scanner-instruction').props.style as never) as {
              color: string;
            }
          ).color,
        ),
      ).toBeGreaterThanOrEqual(4.5);
      await screen.unmount();
    }
    // The same ground in both, and it is the constant the screen documents.
    expect(grounds).toEqual([SCANNER_COLORS.ground, SCANNER_COLORS.ground]);
    expect(luminanceOf(colors.light.bg)).toBeGreaterThan(10);
  });
});

// -- helpers local to the tests ------------------------------------------------------------------

/** The text sits in a column that can shrink and grow, with no clamp and no clipped ancestor. */
function expectWraps(text: { props: Record<string, unknown>; parent: unknown }): void {
  expect(text.props['numberOfLines']).toBeUndefined();
  for (
    let p = text.parent as { props: Record<string, unknown>; parent: unknown } | null;
    p;
    p = p.parent as typeof p | null
  ) {
    const style = (StyleSheet.flatten(p.props['style'] as never) ?? {}) as Record<string, unknown>;
    expect(style['height']).toBeUndefined();
    expect(style['maxHeight']).toBeUndefined();
    expect(style['overflow']).not.toBe('hidden');
  }
}
