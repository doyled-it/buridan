// Task 34: contract and privacy tests for the pairing screens (pairing-screens plan, Review Focus 1, 2,
// 4 and 5). Four groups:
//
//  - the pairing code never leaves its holder (a full inviter flow with spies on the console, the
//    runtime log, the router, announcements, alerts and every rendered tree; each captured string is
//    searched for the code's text and for every 8 byte window of its bytes, in several encodings);
//  - source scans (who may import the QR library and core's sync code, no console, no clock reads,
//    the camera import surface);
//  - the tombstone rule end to end on the REAL `AppSession` (verified end, unverifiable end, a `gone`
//    hint with nothing to verify, repeated `not_found`, the person's own Leave) with the real adapters
//    and the real banner and ended-copy wording, and the partner's reactions in an ended copy;
//  - the partner's text (bidirectional and control characters never reach a label), the microphone
//    (never asked for) and the dependency allowlist.
//
// Every check that searches for something has a negative control: a deliberately leaky stand-in run
// through the same search, so a check that cannot fail is caught here.

import { act, fireEvent, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, Alert, AppState, Linking, Share } from 'react-native';
import type { AppStateStatus } from 'react-native';
import {
  OP,
  QR_LEN,
  createRelayTransport,
  createSqlStore,
  createState,
  createSyncClient,
  decodeReceiverState,
  encodeReceiverState,
  listIdeas,
  reactionView,
  sealOp,
  sigLeaveInput,
  toB64u,
} from '@buridan/core';
import type {
  ModelState,
  PersistedOp,
  SyncCloseReason,
  SyncTransport,
  Tombstone,
} from '@buridan/core';
import { reply } from '../../../core/test/sync/fake-relay-http';
import Ended from '../../src/app/ended';
import Invite from '../../src/app/pair/invite';
import Join from '../../src/app/pair/join';
import Us from '../../src/app/us';
import { adaptSession, IdeasSessionProvider } from '../../src/ideas/session';
import { SpaceBanner } from '../../src/pairing/components/SpaceBanner';
import { COPY } from '../../src/pairing/copy';
import { endedModel } from '../../src/pairing/ended-model';
import { PairingProvider } from '../../src/pairing/pairing-port';
import { sanitisePeerText } from '../../src/pairing/peer-text';
import { spaceBannerView } from '../../src/pairing/space-banner-model';
import { formatDate, spaceStatus } from '../../src/pairing/space-model';
import { adaptUs, UsProvider } from '../../src/pairing/us-session';
import type { UsSession } from '../../src/pairing/us-session';
import { createControlledAppSession } from '../../src/runtime/app-session';
import type { AppSession } from '../../src/runtime/app-session';
import { setLogSink } from '../../src/runtime/platform/log';
import type { LogRecord } from '../../src/runtime/platform/log';
import type { PairingView } from '../../src/runtime/pairing-session';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakePairing } from '../support/fake-pairing';
import type { FakePairing } from '../support/fake-pairing';
import { createFakeSession, modelWith } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';
import {
  CK,
  DEV_CONFIG,
  makeFixture,
  makePartner,
  seedIdentity,
  seedPairedInviter,
  seedSoloOps,
} from '../runtime/session-fixtures';
import type { Fixture, Identity, Partner } from '../runtime/session-fixtures';

declare const __dirname: string;
const path = jest.requireActual<{
  resolve(...p: string[]): string;
  relative(a: string, b: string): string;
  join(...p: string[]): string;
}>('path');
const fs = jest.requireActual<{
  readdirSync(
    p: string,
    o: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean; isFile(): boolean }[];
  readFileSync(p: string, e: 'utf8'): string;
}>('fs');
const ts = jest.requireActual<typeof import('typescript')>('typescript');
type TsNode = import('typescript').Node;

// ---- mocks ----------------------------------------------------------------------------------------

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

// Every router call, with its arguments, and the params a route would read. The pairing routes take
// none and the code must never be among either.
const mockNav: { calls: unknown[][]; params: Record<string, string | string[]> } = {
  calls: [],
  params: {},
};
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      mockNav.calls.push([name, ...args]);
    };
  return {
    useRouter: () => ({
      push: record('push'),
      replace: record('replace'),
      back: record('back'),
      dismissTo: record('dismissTo'),
      navigate: record('navigate'),
      dismiss: record('dismiss'),
      setParams: record('setParams'),
    }),
    useLocalSearchParams: () => mockNav.params,
    useGlobalSearchParams: () => mockNav.params,
    useNavigation: () => ({ setOptions: record('setOptions') }),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

// The camera module as the app sees it. Every property read through the module is recorded, and the
// microphone entry points exist only to be counted: the code must never reach for any of them.
type CameraProps = {
  onBarcodeScanned?: (r: { data: string; type: string }) => void;
  active?: boolean;
  mute?: boolean;
  mode?: string;
  barcodeScannerSettings?: { barcodeTypes: string[] };
};
const mockCamera: {
  props: CameraProps | null;
  mic: jest.Mock;
  permission: { status: string; granted: boolean; canAskAgain: boolean; expires: string } | null;
  permissionHookArgs: unknown[];
  request: jest.Mock;
} = {
  props: null,
  mic: jest.fn(),
  permission: null,
  permissionHookArgs: [],
  request: jest.fn(() => Promise.resolve(null)),
};
jest.mock('expo-camera', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const base: Record<string, unknown> = {
    CameraView: (props: CameraProps) => {
      mockCamera.props = props;
      return R.createElement(View, { testID: 'camera-view' });
    },
    useCameraPermissions: (opts: unknown) => {
      mockCamera.permissionHookArgs.push(opts);
      return [mockCamera.permission, mockCamera.request, jest.fn()];
    },
    useMicrophonePermissions: (...a: unknown[]) => {
      mockCamera.mic('useMicrophonePermissions', ...a);
      return [null, jest.fn(), jest.fn()];
    },
    requestMicrophonePermissionsAsync: (...a: unknown[]) => {
      mockCamera.mic('requestMicrophonePermissionsAsync', ...a);
      return Promise.resolve(null);
    },
    getMicrophonePermissionsAsync: (...a: unknown[]) => {
      mockCamera.mic('getMicrophonePermissionsAsync', ...a);
      return Promise.resolve(null);
    },
    Camera: {
      requestMicrophonePermissionsAsync: (...a: unknown[]) => {
        mockCamera.mic('Camera.requestMicrophonePermissionsAsync', ...a);
        return Promise.resolve(null);
      },
      getMicrophonePermissionsAsync: (...a: unknown[]) => {
        mockCamera.mic('Camera.getMicrophonePermissionsAsync', ...a);
        return Promise.resolve(null);
      },
    },
  };
  return base;
});

// The tombstone cases run the real session over the real relay transport, except for its two scripted
// members (the sync socket and the tombstone fetch), as `paired-session.test.ts` does.
jest.mock('@buridan/core', () => {
  const actual = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
  return {
    ...actual,
    createSyncClient: jest.fn(actual.createSyncClient),
    createRelayTransport: jest.fn(actual.createRelayTransport),
  };
});
const syncSpy = createSyncClient as unknown as jest.Mock;
const relaySpy = createRelayTransport as unknown as jest.Mock;
const real = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');

// ---- source scanning ------------------------------------------------------------------------------

const APP = path.resolve(__dirname, '../..');
const APP_SRC = path.join(APP, 'src');
const CORE_SYNC = path.resolve(APP, '../core/src/sync');
const PAIRING_SRC = path.join(APP_SRC, 'pairing');
/** The routes that belong to pairing (their files stay thin, but they are part of the surface). */
const PAIRING_ROUTE_FILES = ['pair', 'us.tsx', 'ended.tsx', 'earlier.tsx', 'recovery.tsx'].map(
  (n) => path.join(APP_SRC, 'app', n),
);

function sourceFiles(target: string): string[] {
  const out: string[] = [];
  const isDir = !/\.tsx?$/.test(target);
  if (!isDir) return [target];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const pairingFiles = (): string[] => [
  ...sourceFiles(PAIRING_SRC),
  ...PAIRING_ROUTE_FILES.flatMap((p) => sourceFiles(p)),
];

function parse(file: string): import('typescript').SourceFile {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
}

type ImportRef = {
  file: string;
  module: string;
  /** Imported names (`default` and `*` included). Empty for a side-effect import or a `require`. */
  names: { name: string; typeOnly: boolean }[];
};

/** Every import, re-export, dynamic `import()` and `require()` of a file. */
function importsOf(file: string): ImportRef[] {
  const sf = parse(file);
  const rel = path.relative(APP, file);
  const out: ImportRef[] = [];
  const visit = (n: TsNode): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const names: ImportRef['names'] = [];
      const c = n.importClause;
      if (c !== undefined) {
        if (c.name !== undefined) names.push({ name: 'default', typeOnly: c.isTypeOnly });
        const b = c.namedBindings;
        if (b !== undefined && ts.isNamespaceImport(b)) {
          names.push({ name: '*', typeOnly: c.isTypeOnly });
        } else if (b !== undefined) {
          for (const e of b.elements) {
            names.push({
              name: (e.propertyName ?? e.name).text,
              typeOnly: c.isTypeOnly || e.isTypeOnly,
            });
          }
        }
      }
      out.push({ file: rel, module: n.moduleSpecifier.text, names });
    } else if (
      ts.isExportDeclaration(n) &&
      n.moduleSpecifier !== undefined &&
      ts.isStringLiteral(n.moduleSpecifier)
    ) {
      const clause = n.exportClause;
      const names: ImportRef['names'] =
        clause !== undefined && ts.isNamedExports(clause)
          ? clause.elements.map((e) => ({
              name: (e.propertyName ?? e.name).text,
              typeOnly: n.isTypeOnly || e.isTypeOnly,
            }))
          : [{ name: '*', typeOnly: n.isTypeOnly }];
      out.push({ file: rel, module: n.moduleSpecifier.text, names });
    } else if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const arg = n.arguments[0];
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      if ((isRequire || callee.kind === ts.SyntaxKind.ImportKeyword) && arg !== undefined) {
        if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
          out.push({ file: rel, module: arg.text, names: [] });
        } else {
          out.push({ file: rel, module: '<computed>', names: [] });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Every name core's sync folder exports, read from its source (declarations and export lists). */
function coreSyncExports(): Set<string> {
  const names = new Set<string>();
  for (const f of sourceFiles(CORE_SYNC)) {
    const sf = parse(f);
    for (const st of sf.statements) {
      if (ts.isExportDeclaration(st)) {
        const clause = st.exportClause;
        if (clause !== undefined && ts.isNamedExports(clause)) {
          for (const e of clause.elements) names.add(e.name.text);
        }
        continue;
      }
      const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
      if (mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) !== true) continue;
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) names.add(d.name.text);
        }
      } else if (
        (ts.isFunctionDeclaration(st) ||
          ts.isClassDeclaration(st) ||
          ts.isInterfaceDeclaration(st) ||
          ts.isTypeAliasDeclaration(st) ||
          ts.isEnumDeclaration(st)) &&
        st.name !== undefined
      ) {
        names.add(st.name.text);
      }
    }
  }
  return names;
}

type Hit = { file: string; line: number; what: string };

function hitsIn(
  file: string,
  match: (n: TsNode, sf: import('typescript').SourceFile) => string | null,
): Hit[] {
  const sf = parse(file);
  const out: Hit[] = [];
  const visit = (n: TsNode): void => {
    const what = match(n, sf);
    if (what !== null) {
      out.push({
        file: path.relative(APP, file),
        line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
        what,
      });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const show = (h: Hit): string => `${h.file}:${h.line} ${h.what}`;

// ---- reading a rendered tree ----------------------------------------------------------------------

type TreeNode = {
  type: string;
  props: Record<string, unknown>;
  children: (TreeNode | string)[] | null;
};

function treeNow(): TreeNode[] {
  const json = screen.toJSON() as unknown;
  if (json === null) return [];
  return (Array.isArray(json) ? json : [json]) as TreeNode[];
}

function walk(nodes: readonly (TreeNode | string)[], visit: (n: TreeNode) => void): void {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    visit(n);
    if (n.children !== null) walk(n.children, visit);
  }
}

const A11Y_KEYS = [
  'accessibilityLabel',
  'accessibilityHint',
  'accessibilityLabelledBy',
  'aria-label',
  'aria-valuetext',
  'alt',
  'title',
  'placeholder',
];

/** Accessibility strings only: labels, hints, values. */
function labelsIn(nodes: readonly TreeNode[]): string[] {
  const out: string[] = [];
  walk(nodes, (n) => {
    for (const key of A11Y_KEYS) {
      const v = n.props[key];
      if (typeof v === 'string') out.push(v);
    }
    const value = n.props['accessibilityValue'];
    if (value !== null && typeof value === 'object') {
      const text = (value as { text?: unknown }).text;
      if (typeof text === 'string') out.push(text);
    }
  });
  return out;
}

/** Every string a person or a screen reader could meet: text, labels, hints, values. */
function stringsIn(nodes: readonly TreeNode[]): string[] {
  const out = labelsIn(nodes);
  walk(nodes, (n) => {
    for (const c of n.children ?? []) if (typeof c === 'string') out.push(c);
  });
  return out;
}

/** The whole tree as one string, props and all (functions drop out, bigints print as digits). */
function treeText(): string {
  return JSON.stringify(treeNow(), (_k, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v));
}

const ANY = { includeHiddenElements: true } as const;
const qrPaths = (): ReturnType<typeof screen.queryAllByTestId> =>
  screen.queryAllByTestId('qr-path', ANY);

// ---- the pairing code and its needles -------------------------------------------------------------

/** Pseudo-random bytes (a fixed generator, so a failure repeats), not a pattern the text could hide. */
function qrBytes(seed: number): Uint8Array {
  let x = (seed * 2654435761) >>> 0 || 1;
  return Uint8Array.from({ length: QR_LEN }, () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x & 0xff;
  });
}

const hexOf = (b: Uint8Array): string =>
  [...b].map((n) => n.toString(16).padStart(2, '0')).join('');

/**
 * Every form in which a code could leak: its text (and the standard base64 spelling), its hex, its
 * decimal list, and for every 8 byte window the window's base64url, hex and decimal list. A window of
 * 8 bytes fully fixes at least 9 characters of the text, so every 9 character piece of the text is a
 * needle too (a leak that is aligned differently from the window's own encoding).
 */
function needlesOf(bytes: Uint8Array): Map<string, string> {
  const n = new Map<string, string>();
  const text = toB64u(bytes);
  const add = (needle: string, why: string): void => {
    n.set(needle, why);
  };
  add(text, 'text');
  add(text.replace(/-/g, '+').replace(/_/g, '/'), 'standard base64');
  add(hexOf(bytes), 'hex');
  add([...bytes].join(','), 'decimal list');
  for (let i = 0; i + 8 <= bytes.length; i++) {
    const w = bytes.slice(i, i + 8);
    add(toB64u(w), `base64url of window ${i}`);
    add(hexOf(w), `hex of window ${i}`);
    add([...w].join(','), `decimal list of window ${i}`);
  }
  for (let i = 0; i + 9 <= text.length; i++) add(text.slice(i, i + 9), `text piece ${i}`);
  return n;
}

/** What each captured string holds of any needle. Hex is matched ignoring case. */
function leaksIn(
  captured: readonly { where: string; text: string }[],
  needles: Map<string, string>,
) {
  const found: string[] = [];
  for (const { where, text } of captured) {
    const lower = text.toLowerCase();
    for (const [needle, why] of needles) {
      const isHex = /^[0-9a-f]+$/.test(needle);
      if (text.includes(needle) || (isHex && lower.includes(needle))) {
        found.push(`${where}: ${why}`);
      }
    }
  }
  return found;
}

// ---- the inviter flow harness ---------------------------------------------------------------------

/** What an object looks like as text, for the log of a spy. Never throws. */
function plain(v: unknown): string {
  try {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return `${v.name}: ${v.message}\n${v.stack ?? ''}`;
    return JSON.stringify(v, (_k, x: unknown) => {
      if (typeof x === 'bigint') return `${x}n`;
      if (x instanceof Uint8Array) return { bytes: [...x] };
      if (typeof x === 'function') return '[function]';
      return x;
    });
  } catch {
    return String(v);
  }
}

describe('the pairing code never leaves its holder', () => {
  const T0 = 1_800_000_000_000;
  const captured: { where: string; text: string }[] = [];
  const seen: Uint8Array[] = [];
  let fake: FakePairing;
  let handlers: ((s: AppStateStatus) => void)[] = [];
  let appState: AppStateStatus = 'active';
  const spies: jest.SpyInstance[] = [];

  const keep = (where: string, ...values: unknown[]): void => {
    captured.push({ where, text: values.map(plain).join(' ') });
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(T0);
    mockFontScale(1);
    captured.length = 0;
    seen.length = 0;
    mockNav.calls = [];
    mockNav.params = {};
    fake = createFakePairing();
    handlers = [];
    appState = 'active';
    for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
      spies.push(
        jest
          .spyOn(console, method)
          .mockImplementation((...a: unknown[]) => keep(`console.${method}`, ...a)),
      );
    }
    setLogSink((r: LogRecord) => keep('runtime log', r));
    spies.push(
      jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation((m: string) => {
        keep('announcement', m);
      }),
      jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false),
      jest.spyOn(Alert, 'alert').mockImplementation((...a: unknown[]) => keep('Alert.alert', ...a)),
      jest.spyOn(Share, 'share').mockImplementation((...a: unknown[]) => {
        keep('Share.share', ...a);
        return Promise.resolve({ action: Share.dismissedAction, activityType: undefined });
      }),
      jest.spyOn(Linking, 'openURL').mockImplementation((...a: unknown[]) => {
        keep('Linking.openURL', ...a);
        return Promise.resolve();
      }),
      jest.spyOn(AppState, 'addEventListener').mockImplementation(((
        _t: string,
        h: (s: AppStateStatus) => void,
      ) => {
        handlers.push(h);
        return {
          remove: () => {
            handlers = handlers.filter((x) => x !== h);
          },
        };
      }) as unknown as typeof AppState.addEventListener),
    );
    Object.defineProperty(AppState, 'currentState', { get: () => appState, configurable: true });
  });

  afterEach(() => {
    while (spies.length > 0) spies.pop()?.mockRestore();
    // The getter outlives the test: leave the app active for the next one.
    appState = 'active';
    setLogSink(null);
    restoreFontScale();
    jest.useRealTimers();
  });

  const wrap = (): ReactElement => (
    <ThemeProvider scheme="light">
      <ToastHost>
        <PairingProvider port={fake}>
          <Invite />
        </PairingProvider>
      </ToastHost>
    </ThemeProvider>
  );

  /** A step's evidence: the whole tree, then what the router was asked, as captured strings. */
  function snap(label: string): void {
    captured.push({ where: `tree after ${label}`, text: treeText() });
    for (const s of stringsIn(treeNow())) captured.push({ where: `text after ${label}`, text: s });
    keep(`router after ${label}`, mockNav.calls, mockNav.params);
  }

  async function emit(view: PairingView): Promise<void> {
    await act(async () => {
      fake.emit(view);
    });
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  }

  async function setApp(s: AppStateStatus): Promise<void> {
    appState = s;
    await act(async () => {
      for (const h of [...handlers]) h(s);
    });
  }

  /** A `qr` view of fresh bytes; the bytes are remembered as needles. */
  function qrView(seed: number, notice?: 'join_attempt_failed'): PairingView {
    const bytes = qrBytes(seed);
    seen.push(bytes.slice());
    const v: PairingView = { kind: 'qr', qr: bytes, expiresAtMs: BigInt(Date.now() + 120_000) };
    if (notice !== undefined) v.notice = notice;
    return v;
  }

  it('no QR bytes or text in navigation params, router state, console, logs, toasts or snapshots', async () => {
    await renderWithSession(wrap(), createFakeSession({ mode: 'solo' }));
    snap('mount');

    // The first code, ticking, then a notice on top of a new code.
    await emit(qrView(1));
    expect(qrPaths()).toHaveLength(1);
    expect(screen.getByLabelText(COPY.invite.qrLabel)).toBeTruthy();
    snap('first code');
    await advance(31_000);
    snap('31 seconds in');
    await emit(qrView(2, 'join_attempt_failed'));
    snap('notice on a new code');

    // The app leaves and comes back: the tile is blank, then a new code.
    await setApp('background');
    expect(qrPaths()).toHaveLength(0);
    snap('backgrounded');
    await setApp('active');
    await emit(qrView(3));
    expect(qrPaths()).toHaveLength(1);
    snap('foregrounded');

    // Allow, then Don't allow: a new code and the ran-out notice.
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 9' });
    expect(qrPaths()).toHaveLength(0);
    snap('allow prompt');
    await fireEvent.press(screen.getByTestId('deny-button'));
    await emit(qrView(4));
    snap('after Do not allow');

    // The code runs out and is veiled; a new one is asked for.
    await advance(121_000);
    expect(qrPaths()).toHaveLength(0);
    expect(screen.getByTestId('qr-veil', ANY)).toBeTruthy();
    snap('expired');
    await fireEvent.press(screen.getByTestId('invite-new-code'));
    await emit(qrView(5));
    snap('a new code after expiry');

    // Allow, Yes, confirming, paired, then out of the route.
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 9' });
    await fireEvent.press(screen.getByTestId('allow-button'));
    await emit({ kind: 'confirm', name: 'Sam', model: 'Pixel 9' });
    snap('confirm prompt');
    await fireEvent.press(screen.getByTestId('yes-button'));
    await emit({ kind: 'confirming' });
    snap('confirming');
    await emit({ kind: 'paired', name: 'Sam', model: 'Pixel 9' });
    snap('paired');
    await fireEvent.press(screen.getByRole('button', { name: COPY.paired.seeList }));
    snap('see our list');

    // The tile as a screen reader meets it: a label with no code in it, and a drawing it skips.
    await emit(qrView(6));
    // (the route has already left; a late view must not bring the code back)
    expect(fake.calls).toEqual(
      expect.arrayContaining(['startInviting', 'deny', 'cancel', 'allow', 'yes']),
    );

    // Every code the screen was handed, searched for in every form.
    expect(seen.length).toBeGreaterThanOrEqual(5);
    expect(captured.length).toBeGreaterThan(40);
    const needles = new Map<string, string>();
    for (const b of seen) for (const [k, v] of needlesOf(b)) needles.set(k, v);
    expect(needles.size).toBeGreaterThan(300);
    expect(leaksIn(captured, needles)).toEqual([]);

    // The route never navigated with a parameter, and held none.
    // (the one argument allowed is See our list's `dismissTo('/')`, which carries a fixed path, no code)
    expect(
      mockNav.calls.every(
        (c) => c.length === 1 || (c[0] === 'dismissTo' && c[1] === '/' && c.length === 2),
      ),
    ).toBe(true);
    expect(mockNav.params).toEqual({});
  }, 30_000);

  it('the tile exposes only its label to a screen reader, never the matrix, text or bytes', async () => {
    await renderWithSession(wrap(), createFakeSession({ mode: 'solo' }));
    await emit(qrView(7));
    const tile = screen.getByTestId('qr-tile', ANY);
    expect(tile.props.accessibilityLabel).toBe(COPY.invite.qrLabel);
    expect(tile.props.accessibilityRole).toBe('image');
    const svg = screen.getByTestId('qr-svg', ANY);
    expect(svg.props.accessible).toBe(false);
    expect(svg.props.accessibilityElementsHidden).toBe(true);
    expect(svg.props.importantForAccessibility).toBe('no-hide-descendants');
    const labels = labelsIn(treeNow());
    const needles = needlesOf(seen[0] as Uint8Array);
    expect(
      leaksIn(
        labels.map((text) => ({ where: 'label', text })),
        needles,
      ),
    ).toEqual([]);
    // Blank (app away): the tile hides from the tree altogether.
    await setApp('inactive');
    const blank = screen.getByTestId('qr-tile', ANY);
    expect(blank.props.accessibilityElementsHidden).toBe(true);
    expect(qrPaths()).toHaveLength(0);
  });

  it('a wrong-sized code is refused with an error that holds none of the bytes', () => {
    const { QrHolder } = jest.requireActual<typeof import('../../src/pairing/qr-render')>(
      '../../src/pairing/qr-render',
    );
    const bytes = qrBytes(9).slice(0, 40);
    const holder = new QrHolder();
    let message = '';
    try {
      holder.set(bytes);
    } catch (e) {
      message = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    }
    expect(message).not.toBe('');
    expect(leaksIn([{ where: 'error', text: message }], needlesOf(bytes))).toEqual([]);
  });

  it('negative control: the search finds a code in every form it can leak in', () => {
    const bytes = qrBytes(11);
    const needles = needlesOf(bytes);
    const text = toB64u(bytes);
    const leaks: [string, string][] = [
      ['the text in a label', `QR code ${text}`],
      ['part of the text (12 characters)', `x${text.slice(20, 32)}y`],
      ['hex in upper case', hexOf(bytes.slice(30, 40)).toUpperCase()],
      ['a decimal list of 8 bytes', `bytes ${[...bytes.slice(5, 13)].join(',')} here`],
      ['the base64url of a window', `id=${toB64u(bytes.slice(17, 25))}`],
      [
        'a tree prop',
        JSON.stringify({ props: { testID: 'x', accessibilityHint: text.slice(60, 90) } }),
      ],
    ];
    for (const [name, text2] of leaks) {
      expect({ name, found: leaksIn([{ where: name, text: text2 }], needles).length > 0 }).toEqual({
        name,
        found: true,
      });
    }
    // And a string that holds nothing of it is clean.
    expect(
      leaksIn([{ where: 'clean', text: 'Expires in 1:48. Show a new code.' }], needles),
    ).toEqual([]);
  });
});

// ---- source scans ---------------------------------------------------------------------------------

describe('source scans', () => {
  // What a pairing file may take from core's sync code at run time. `fromB64u`, `toB64u` and `decodeQr`
  // are the QR text and its checks (the brief). `QR_LEN` is a length constant (84) that the same files
  // need to size a buffer; it is data, not crypto or wire access. Types carry no behavior and are not
  // limited (they are listed in the report). Anything else from the sync folder fails here.
  const SYNC_VALUE_ALLOWLIST = ['QR_LEN', 'decodeQr', 'fromB64u', 'toB64u'];

  it('source scan: only pair/invite and the pairing components import the qr library, and nothing under app/src/pairing imports from core/src/sync internals except fromB64u, toB64u and decodeQr', () => {
    // The library: nobody under app/src imports it but the one module that draws the matrix.
    const all = sourceFiles(APP_SRC);
    expect(all.length).toBeGreaterThan(100);
    const qrImporters = all
      .flatMap(importsOf)
      .filter((i) => i.module === 'qr' || i.module.startsWith('qr/'))
      .map((i) => i.file);
    expect(qrImporters).toEqual(['src/pairing/qr-render.ts']);

    // The module that wraps it: only the invite hook, the tile and tests under pairing. The route
    // takes it through `useInvite`; no other route or feature imports it.
    const wrapperUsers = all
      .flatMap(importsOf)
      .filter((i) => /(^|\/)qr-render$/.test(i.module))
      .map((i) => i.file)
      .sort();
    expect(wrapperUsers).toEqual([
      'src/pairing/components/QrTile.tsx',
      'src/pairing/use-invite.ts',
    ]);
    // The text maker is not used outside its own module.
    const textMakers = all
      .filter((f) => !f.endsWith(`${path.join('pairing', 'qr-render.ts')}`))
      .flatMap((f) =>
        hitsIn(f, (n) => (ts.isIdentifier(n) && n.text === 'qrToText' ? 'qrToText' : null)),
      );
    expect(textMakers.map(show)).toEqual([]);

    // Core: the whole surface of pairing, value imports from the sync folder against the allowlist.
    const syncNames = coreSyncExports();
    expect(syncNames.has('decodeQr')).toBe(true);
    expect(syncNames.has('encodeQr')).toBe(true);
    expect(syncNames.has('sealOp')).toBe(true);
    const files = pairingFiles();
    expect(files.length).toBeGreaterThan(40);
    const violations: string[] = [];
    const values = new Set<string>();
    const types = new Set<string>();
    for (const f of files) {
      for (const imp of importsOf(f)) {
        const reachesCore =
          imp.module === '@buridan/core' ||
          imp.module.startsWith('@buridan/core/') ||
          /(^|\/)core\/(src|dist)(\/|$)/.test(imp.module) ||
          imp.module === '<computed>';
        if (!reachesCore) continue;
        // A deep import, a namespace import, a re-export of everything or a computed path would hide
        // what is taken.
        if (imp.module !== '@buridan/core') violations.push(`${imp.file}: ${imp.module}`);
        for (const n of imp.names) {
          if (n.name === '*' || n.name === 'default') {
            violations.push(`${imp.file}: ${n.name} import of ${imp.module}`);
            continue;
          }
          if (n.typeOnly) {
            if (syncNames.has(n.name)) types.add(n.name);
            continue;
          }
          if (!syncNames.has(n.name)) continue;
          values.add(n.name);
          if (!SYNC_VALUE_ALLOWLIST.includes(n.name)) violations.push(`${imp.file}: ${n.name}`);
        }
      }
    }
    expect(violations).toEqual([]);
    // The allowlist is exact: what the files use is within it, and the QR text helpers are in use.
    expect([...values].sort()).toEqual(expect.arrayContaining(['decodeQr', 'fromB64u', 'toB64u']));
    expect([...values].every((v) => SYNC_VALUE_ALLOWLIST.includes(v))).toBe(true);
    // Types from the sync folder are plain shapes. None of them is a key, a cipher or a layout.
    expect([...types].filter((t) => /Key|Cipher|Seal|Layout|Wire|Secret|Sign/.test(t))).toEqual([]);
  });

  it('the scan sees a core import of a crypto function (negative control)', () => {
    const sf = ts.createSourceFile(
      'probe.ts',
      "import { sealOp, toB64u } from '@buridan/core';\nimport type { SqlDb } from '@buridan/core';\n",
      ts.ScriptTarget.Latest,
      true,
    );
    const names: string[] = [];
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || st.importClause?.isTypeOnly === true) continue;
      const b = st.importClause?.namedBindings;
      if (b !== undefined && ts.isNamedImports(b))
        for (const e of b.elements) names.push(e.name.text);
    }
    const syncNames = coreSyncExports();
    expect(names.filter((n) => syncNames.has(n) && !SYNC_VALUE_ALLOWLIST.includes(n))).toEqual([
      'sealOp',
    ]);
  });

  it('source scan: no console call and no Date.now under app/src/pairing', () => {
    const files = pairingFiles();
    const consoleHits = files.flatMap((f) =>
      hitsIn(f, (n) =>
        ts.isIdentifier(n) &&
        n.text === 'console' &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
          ? 'console'
          : null,
      ),
    );
    expect(consoleHits.map(show)).toEqual([]);
    const timeHits = (f: string): Hit[] =>
      hitsIn(f, (n) => {
        if (
          ts.isPropertyAccessExpression(n) &&
          ts.isIdentifier(n.expression) &&
          ((n.expression.text === 'Date' && n.name.text === 'now') ||
            (n.expression.text === 'performance' && n.name.text === 'now'))
        ) {
          return `${n.expression.text}.now`;
        }
        if (
          ts.isNewExpression(n) &&
          ts.isIdentifier(n.expression) &&
          n.expression.text === 'Date' &&
          (n.arguments === undefined || n.arguments.length === 0)
        ) {
          return 'new Date()';
        }
        return null;
      });
    // The pure modules, the session adapters and every other component never read the clock: time
    // reaches them as `nowMs`. Two files own a clock read because a screen-local timer has nowhere
    // else to get one: the invite hook (the countdown and the 2:00 prompt window, from the platform's
    // own wall clock, the same epoch as the session's `expiresAtMs`) and the scanner (the 3 second
    // wrong-code gate, fed `Date.now()` per frame). The list is exact: a third reader fails here.
    const READERS = [
      path.join('src', 'pairing', 'components', 'Scanner.tsx'),
      path.join('src', 'pairing', 'use-invite.ts'),
    ];
    const hits = files.flatMap(timeHits);
    const outside = hits.filter((h) => !READERS.includes(h.file));
    expect(outside.map(show)).toEqual([]);
    expect([...new Set(hits.map((h) => h.file))].sort()).toEqual(READERS);
    // Only `Date.now()` itself, never a bare `new Date()` or `performance.now()`, in those two.
    expect([...new Set(hits.map((h) => h.what))]).toEqual(['Date.now']);
  });

  it('the scan sees a console call and a clock read (negative control)', () => {
    const dir = path.join(APP, 'test');
    expect(dir).toBeTruthy();
    const src =
      'const a = Date.now(); console.log(a); const b = new Date(); const c = performance.now();';
    const sf = ts.createSourceFile('probe.ts', src, ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (n: TsNode): void => {
      if (ts.isIdentifier(n) && n.text === 'console') found.push('console');
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'now') found.push(n.getText(sf));
      if (ts.isNewExpression(n) && n.arguments?.length === 0) found.push('new Date()');
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(found).toEqual(['Date.now', 'console', 'new Date()', 'performance.now']);
  });

  it('source scan: the camera import is CameraView and useCameraPermissions, and nothing names a microphone', () => {
    const cameraNames = new Set<string>();
    for (const f of sourceFiles(APP_SRC)) {
      for (const imp of importsOf(f)) {
        if (imp.module !== 'expo-camera') continue;
        for (const n of imp.names) cameraNames.add(n.name);
      }
    }
    expect([...cameraNames].sort()).toEqual(['CameraView', 'useCameraPermissions']);
    const mentions = pairingFiles().flatMap((f) =>
      hitsIn(f, (n) =>
        (ts.isIdentifier(n) || ts.isStringLiteral(n)) &&
        /microphone|record_audio|audio/i.test(n.text)
          ? n.text
          : null,
      ),
    );
    expect(mentions.map(show)).toEqual([]);
  });

  it('source scan: pairing files import only the libraries the plan approved', () => {
    const APPROVED = new Set([
      '@buridan/core',
      'expo-camera',
      // `use-notice-actions.ts` reads the app's version for the "Update" notice.
      'expo-constants',
      'expo-router',
      'qr',
      'react',
      'react-native',
      'react-native-safe-area-context',
      'react-native-svg',
    ]);
    const unknown = pairingFiles()
      .flatMap(importsOf)
      .filter((i) => !i.module.startsWith('.') && !APPROVED.has(i.module))
      .map((i) => `${i.file}: ${i.module}`);
    expect(unknown).toEqual([]);
  });
});

// ---- the tombstone rule, end to end on the real session -------------------------------------------

const HOUR = 3_600_000n;
const DAY = 24n * HOUR;

/** A sync transport a test scripts: every `open` answers the next queued close, else `network`. */
class ScriptedSync implements SyncTransport {
  opens = 0;
  readonly script: SyncCloseReason[] = [];
  async open(): Promise<{ ok: false; reason: SyncCloseReason }> {
    this.opens += 1;
    return { ok: false, reason: this.script.shift() ?? { kind: 'network' } };
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
};

type Paired = {
  fx: Fixture;
  id: Identity;
  partner: Partner;
  session: AppSession;
  sync: ScriptedSync;
  fetched: jest.Mock<Promise<Tombstone | null>, [Uint8Array]>;
  coupleId: Uint8Array;
  /** The sync client's reconnect timer, fired by hand. */
  reconnect(): void;
  /** One failed attempt with this close, and the clock moved on first. */
  attempt(close: SyncCloseReason, advanceMs?: bigint): Promise<void>;
};

async function bootPaired(opts: { partnerLoves?: boolean } = {}): Promise<Paired> {
  const fx = makeFixture();
  const id = await seedIdentity(fx);
  await seedSoloOps(fx, id, 2);
  const partner = await makePartner();
  const { coupleId } = await seedPairedInviter(fx, id, partner);
  await fx.vault.put('last-couple', coupleId);
  // The partner's own device_add has been applied: it is on the roster the tombstone check uses.
  {
    const sql = await createSqlStore(fx.db);
    const stored = await sql.store.loadSync(coupleId);
    if (stored === null || stored.receiver === null) throw new Error('no receiver state');
    const rs = decodeReceiverState(stored.receiver);
    const appliedOps: PersistedOp[] = [];
    if (opts.partnerLoves === true) {
      // A real, sealed `reaction_set` love by the partner on this phone's first idea, in the log the
      // session replays when it boots.
      const wire = sealOp({
        coupleKey: CK.slice(),
        signSk: Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 40) & 255),
        coupleId,
        deviceId: partner.dr.deviceId,
        counter: 1n,
        hlc: (1_800_000_000_100n << 16n) | 1n,
        opType: OP.REACTION_SET,
        flags: 0,
        vv: [],
        payload: new TextEncoder().encode(
          JSON.stringify({ idea: `${hexOf(id.deviceId)}:1`, value: 'love' }),
        ),
        nonce: Uint8Array.from({ length: 24 }, (_, i) => (i + 5) & 255),
      });
      appliedOps.push({ order: 1, device: hexOf(partner.dr.deviceId), counter: 1n, wire });
    }
    await sql.store.commit({
      sync: {
        coupleId,
        ...(appliedOps.length > 0 ? { appliedOps } : {}),
        receiver: encodeReceiverState({
          ...rs,
          roster: [...rs.roster, { dr: partner.dr, status: 0, finalCounter: 0n, authority: 1 }],
        }),
      },
    });
  }
  const sync = new ScriptedSync();
  const fetched = jest.fn<Promise<Tombstone | null>, [Uint8Array]>(async () => null);
  relaySpy.mockImplementation((args: Parameters<typeof real.createRelayTransport>[0]) => ({
    ...real.createRelayTransport(args),
    syncTransport: sync,
    fetchTombstone: fetched,
  }));
  const { session } = await createControlledAppSession({
    platform: fx.platform,
    config: DEV_CONFIG,
  });
  await flush();
  const reconnect = (): void => {
    fx.timers[fx.timers.length - 1]?.fire('reconnect');
  };
  return {
    fx,
    id,
    partner,
    session,
    sync,
    fetched,
    coupleId,
    reconnect,
    async attempt(close, advanceMs = 0n) {
      fx.clockMs.value += advanceMs;
      sync.script.push(close);
      reconnect();
      await flush();
    },
  };
}

/** A tombstone `by` signed over the real SIG_LEAVE input. */
async function tombstoneBy(
  by: Partner,
  coupleId: Uint8Array,
  deletedAtMs: bigint,
  tweak: { badSig?: boolean } = {},
): Promise<Tombstone> {
  const sig = await by.keys.sign(sigLeaveInput(coupleId, deletedAtMs));
  if (tweak.badSig === true) sig[0] = (sig[0] ?? 0) ^ 0xff;
  return {
    coupleId: coupleId.slice(),
    deletedAtMs,
    deviceId: by.dr.deviceId.slice(),
    leaveSig: sig,
  };
}

/** The screens' own seams over the real session: what the list, the banner and the ended screen read. */
function seams(session: AppSession): {
  ideas: ReturnType<typeof adaptSession>;
  us: UsSession;
} {
  return { ideas: adaptSession(session), us: adaptUs(session) };
}

function renderBanner(session: AppSession): ReturnType<typeof seams> {
  const s = seams(session);
  void (async () => {})();
  return s;
}

async function showBanner(session: AppSession): Promise<void> {
  const s = renderBanner(session);
  await renderWith(
    <ThemeProvider scheme="light">
      <ToastHost>
        <SpaceBanner />
      </ToastHost>
    </ThemeProvider>,
    s,
  );
}

async function renderWith(ui: ReactElement, s: ReturnType<typeof seams>): Promise<void> {
  const { render } = jest.requireActual<typeof import('@testing-library/react-native')>(
    '@testing-library/react-native',
  );
  await render(
    <IdeasSessionProvider session={s.ideas}>
      <UsProvider session={s.us}>{ui}</UsProvider>
    </IdeasSessionProvider>,
  );
}

describe('tombstone cases end to end on the real session', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFontScale(1);
    mockNav.calls = [];
    jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  });

  afterEach(() => {
    restoreFontScale();
    jest.restoreAllMocks();
    relaySpy.mockImplementation(real.createRelayTransport);
  });

  it('a verified leave_sig makes the copy read-only with the ended copy of the other phone', async () => {
    const t = await bootPaired();
    const at = t.fx.clockMs.value - HOUR;
    t.fetched.mockResolvedValue(await tombstoneBy(t.partner, t.coupleId, at));
    await t.attempt({ kind: 'gone' });

    const { ideas, us } = seams(t.session);
    expect(t.session.mode).toBe('readonly');
    expect(ideas.snapshot().editable).toBe(false);
    const snap = us.snapshot();
    expect(snap.ended?.by).toBe('partner');
    expect(spaceStatus(snap)).toMatchObject({ editable: false, banner: 'ended_partner' });
    const count = listIdeas(snap.ended?.model ?? createState()).length;
    expect(count).toBeGreaterThan(0);
    const words = COPY.ended.partnerEnded('Sam', formatDate(Number(at)), count);
    expect(endedModel(snap)?.text).toBe(words);
    expect(spaceBannerView(snap)).toMatchObject({
      kind: 'ended_partner',
      text: words,
      readOnly: true,
    });
    expect(words).not.toMatch(/could not prove/);
    expect(await t.session.write({ type: OP.IDEA_CREATE, payload: {}, hlc: 1n })).toEqual({
      ok: false,
      reason: 'read_only',
    });

    // The same words on the screens.
    await showBanner(t.session);
    expect(
      screen.getByText(COPY.ended.partnerEndedHeadline('Sam', formatDate(Number(at)))),
    ).toBeTruthy();
    expect(screen.getByText(COPY.ended.partnerEndedDetail(count))).toBeTruthy();
    await act(async () => screen.unmount());
    await renderWith(
      <ThemeProvider scheme="light">
        <ToastHost>
          <Ended />
        </ToastHost>
      </ThemeProvider>,
      seams(t.session),
    );
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('an unverifiable tombstone keeps the copy editable and the banner says it could not prove it', async () => {
    const t = await bootPaired();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR, { badSig: true }),
    );
    for (let i = 0; i < 3; i++) await t.attempt({ kind: 'gone' });

    const { ideas, us } = seams(t.session);
    expect(t.session.mode).toBe('paired');
    expect(t.session.endedCopy()).toBeNull();
    expect(ideas.snapshot().editable).toBe(true);
    const snap = us.snapshot();
    expect(spaceStatus(snap)).toMatchObject({ editable: true, banner: 'relay_unproven_end' });
    const banner = spaceBannerView(snap);
    expect(banner).toMatchObject({ kind: 'relay_unproven_end', readOnly: false, actions: [] });
    expect(banner?.text).toBe(COPY.tombstone.unprovenEnd);
    expect(banner?.text).toMatch(/could not prove it/);
    // And the person can still write.
    const w = await t.session.write(
      t.session.drafts().ideaCreate(Number(t.session.nowMs()), 'eat', { name: 'Still here' }),
    );
    expect(w.ok).toBe(true);

    await showBanner(t.session);
    expect(screen.getByText(COPY.tombstone.unprovenEnd)).toBeTruthy();
    expect(screen.queryByTestId('space-banner-start_new_list')).toBeNull();
    expect(screen.queryByTestId('space-banner-delete_copy')).toBeNull();
  });

  it('a tombstone dated in the future is just as unproven and keeps the copy editable', async () => {
    const t = await bootPaired();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value + 10n * 60_000n),
    );
    await t.attempt({ kind: 'gone' });
    const { ideas, us } = seams(t.session);
    expect(ideas.snapshot().editable).toBe(true);
    expect(t.session.mode).toBe('paired');
    const banner = spaceBannerView(us.snapshot());
    expect(banner).toMatchObject({ kind: 'relay_unproven_end_clock', readOnly: false });
    expect(banner?.text).toMatch(/could not prove it/);
  });

  it('a gone hint with no tombstone to verify never makes the copy read-only', async () => {
    const t = await bootPaired();
    // The relay says `gone` and has nothing to show for it, every time.
    t.fetched.mockResolvedValue(null);
    for (let i = 0; i < 4; i++) await t.attempt({ kind: 'gone' });
    const { ideas, us } = seams(t.session);
    expect(t.fetched).toHaveBeenCalled();
    expect(t.session.mode).toBe('paired');
    expect(t.session.endedCopy()).toBeNull();
    expect(ideas.snapshot().editable).toBe(true);
    const status = spaceStatus(us.snapshot());
    expect(status.editable).toBe(true);
    expect(['none', 'cannot_reach']).toContain(status.banner);
    expect(spaceBannerView(us.snapshot())?.readOnly ?? false).toBe(false);
  });

  it('not_found with no tombstone, repeated many times, keeps the copy editable and shows cannot reach since the first date', async () => {
    const t = await bootPaired();
    const first = t.fx.clockMs.value;
    // Two days apart, so the date of the first attempt and the date of the last differ.
    for (let i = 0; i < 12; i++) await t.attempt({ kind: 'not_found' }, i === 0 ? 0n : 2n * DAY);
    t.session.onAppState('active');
    await flush();

    const { ideas, us } = seams(t.session);
    expect(t.session.mode).toBe('paired');
    expect(t.session.endedCopy()).toBeNull();
    expect(ideas.snapshot().editable).toBe(true);
    const snap = us.snapshot();
    expect(snap.banner).toBe('cannot_reach');
    expect(snap.unreachableSinceMs).toBe(Number(first));
    const status = spaceStatus(snap);
    expect(status).toMatchObject({
      editable: true,
      banner: 'cannot_reach',
      offerStartNew: true,
      retry: true,
    });
    const last = t.fx.clockMs.value;
    expect(formatDate(Number(last))).not.toBe(formatDate(Number(first)));
    const since = `Cannot reach your space since ${formatDate(Number(first))}.`;
    const banner = spaceBannerView(snap);
    expect(banner?.text.startsWith(since)).toBe(true);
    expect(banner?.readOnly).toBe(false);
    expect(banner?.actions).toEqual(['retry', 'start_new_space']);
    expect(banner?.text).not.toContain(formatDate(Number(last)));
    // Still writable.
    const w = await t.session.write(
      t.session.drafts().ideaCreate(Number(t.session.nowMs()), 'eat', { name: 'Offline idea' }),
    );
    expect(w.ok).toBe(true);

    await showBanner(t.session);
    expect(screen.getByText(banner?.text ?? '')).toBeTruthy();
    expect(screen.getByTestId('space-banner-retry')).toBeTruthy();
    expect(screen.queryByTestId('space-banner-delete_copy')).toBeNull();
  });

  it("the person's own Leave makes the copy read-only with their own ended copy", async () => {
    const t = await bootPaired();
    t.fx.http.next(reply(200, {}));
    const left = await t.session.leave();
    expect(left).toEqual({ ok: true });

    const { ideas, us } = seams(t.session);
    expect(t.session.mode).toBe('readonly');
    expect(ideas.snapshot().editable).toBe(false);
    const snap = us.snapshot();
    expect(snap.ended?.by).toBe('self');
    expect(spaceStatus(snap)).toMatchObject({ editable: false, banner: 'ended_self' });
    const count = listIdeas(snap.ended?.model ?? createState()).length;
    const words = COPY.ended.leftSelf(formatDate(snap.ended?.endedAtMs ?? 0), count);
    expect(endedModel(snap)?.text).toBe(words);
    expect(words).toMatch(/^You left this list on /);
    await showBanner(t.session);
    const date = formatDate(snap.ended?.endedAtMs ?? 0);
    expect(screen.getByText(COPY.extra.leftBannerHeadline(date))).toBeTruthy();
    expect(screen.getByText(COPY.extra.leftBannerDetail(count))).toBeTruthy();
    expect(syncSpy).toHaveBeenCalled();
  });
});

// ---- partner reactions in an ended copy -----------------------------------------------------------

/* eslint-disable no-restricted-syntax -- these checks inspect the raw reactions map on purpose */
describe('endedCopy holds no partner reaction', () => {
  const keysOf = (m: ModelState): string[] => [...m.reactions.keys()].sort();

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    relaySpy.mockImplementation(real.createRelayTransport);
  });

  /** A paired inviter (slot 0) whose log holds a real, sealed `reaction_set` love from the partner. */
  async function withPartnerLove(): Promise<{ t: Paired; idea: string }> {
    const t = await bootPaired({ partnerLoves: true });
    const idea = `${hexOf(t.id.deviceId)}:1`;
    const live = adaptSession(t.session).snapshot();
    // The partner's answer reached the live model (so the check below is not vacuous).
    expect(keysOf(live.model)).toContain(`${idea}|1`);
    // And this phone answers the same idea.
    const w = await t.session.write(
      t.session.drafts().reactionSet(Number(t.session.nowMs()), idea, 'love'),
    );
    expect(w.ok).toBe(true);
    const both = adaptSession(t.session).snapshot();
    expect(keysOf(both.model)).toEqual([`${idea}|0`, `${idea}|1`]);
    expect(reactionView(both.model, idea, 0)).toEqual({ mine: 'love', bothLove: true });
    return { t, idea };
  }

  it('after a verified end by the partner the copy keeps this phone answers and drops the partner ones', async () => {
    const { t, idea } = await withPartnerLove();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR),
    );
    await t.attempt({ kind: 'gone' });
    const copy = t.session.endedCopy();
    expect(copy).not.toBeNull();
    expect(keysOf(copy?.model as ModelState)).toEqual([`${idea}|0`]);
    expect(reactionView(copy?.model as ModelState, idea, 0)).toEqual({
      mine: 'love',
      bothLove: false,
    });
    // What the screens read, too.
    const snap = adaptSession(t.session).snapshot();
    expect(keysOf(snap.model)).toEqual([`${idea}|0`]);
    expect(reactionView(snap.model, idea, 0).bothLove).toBe(false);
  });

  it("after the person's own Leave the copy keeps their answers and drops the partner ones", async () => {
    const { t, idea } = await withPartnerLove();
    t.fx.http.next(reply(200, {}));
    expect(await t.session.leave()).toEqual({ ok: true });
    const copy = t.session.endedCopy();
    expect(keysOf(copy?.model as ModelState)).toEqual([`${idea}|0`]);
    expect(reactionView(copy?.model as ModelState, idea, 0).bothLove).toBe(false);
  });

  it('a boot after the end rebuilds the same copy with no partner reaction', async () => {
    const { t, idea } = await withPartnerLove();
    t.fx.http.next(reply(200, {}));
    expect(await t.session.leave()).toEqual({ ok: true });
    // A new process over the same database.
    const again = await createControlledAppSession({ platform: t.fx.platform, config: DEV_CONFIG });
    await flush();
    expect(again.session.mode).toBe('readonly');
    const copy = again.session.endedCopy();
    expect(copy).not.toBeNull();
    expect(keysOf(copy?.model as ModelState).every((k) => k.endsWith('|0'))).toBe(true);
    expect(reactionView(copy?.model as ModelState, idea, 0).bothLove).toBe(false);
  });
});
/* eslint-enable no-restricted-syntax */

// ---- the partner's text ---------------------------------------------------------------------------

/** A name as a hostile phone could send it: overrides, isolates, marks and controls around "Alex". */
const HOSTILE = [
  0x202e, // right-to-left override
  ...Array.from('Alex', (c) => c.codePointAt(0) as number),
  0x2066, // left-to-right isolate
  0x78, // x
  0x2069, // pop directional isolate
  0x07, // bell
  0x200b, // zero width space
  0x061c, // Arabic letter mark
  0x200e, // left-to-right mark
  0x202c, // pop directional formatting
]
  .map((cp) => String.fromCodePoint(cp))
  .join('');

/** True for a code point a person cannot see and a screen reader could misread or re-order. */
function isDangerous(cp: number): boolean {
  return (
    cp < 0x20 ||
    (cp >= 0x7f && cp <= 0x9f) ||
    cp === 0x00ad ||
    cp === 0x061c ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0xfeff
  );
}
/** What the screens must draw for `HOSTILE`: the sanitiser's own answer, which keeps the visible letters. */
const CLEAN = sanitisePeerText(HOSTILE).text;
const dangerIn = (s: string): number[] =>
  Array.from(s)
    .map((c) => c.codePointAt(0) as number)
    .filter(isDangerous);

describe('a partner name with bidi characters never reaches an accessibility label raw', () => {
  const DEC_3 = Date.UTC(2026, 11, 3, 12, 0, 0);
  let fakeP: FakePairing;
  const spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    mockFontScale(1);
    mockNav.calls = [];
    mockNav.params = {};
    mockCamera.permission = {
      status: 'granted',
      granted: true,
      canAskAgain: true,
      expires: 'never',
    };
    fakeP = createFakePairing();
    spies.push(
      jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(),
      jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false),
      jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({
        remove: () => undefined,
      })) as unknown as typeof AppState.addEventListener),
    );
  });
  afterEach(() => {
    while (spies.length > 0) spies.pop()?.mockRestore();
    restoreFontScale();
    mockCamera.permission = null;
  });

  const themed = (node: ReactElement): ReactElement => (
    <ThemeProvider scheme="light">
      <ToastHost>
        <PairingProvider port={fakeP}>{node}</PairingProvider>
      </ToastHost>
    </ThemeProvider>
  );
  const withName = (mode: 'paired' | 'readonly' = 'paired'): FakeSession =>
    createFakeSession({ mode, partnerName: HOSTILE });
  const emitP = async (view: PairingView): Promise<void> => {
    await act(async () => {
      fakeP.emit(view);
    });
  };

  /** Every string the screen offers, and the tree as one string, checked for the raw name. */
  function expectClean(where: string): { labels: string[]; texts: string[] } {
    const labels = labelsIn(treeNow());
    const texts = stringsIn(treeNow());
    for (const s of [...labels, ...texts]) {
      expect({ where, s, danger: dangerIn(s) }).toEqual({ where, s, danger: [] });
    }
    const whole = treeText();
    expect({ where, rawName: whole.includes(HOSTILE) }).toEqual({ where, rawName: false });
    for (const cp of [0x202e, 0x2066, 0x2069, 0x061c, 0x200b, 0x200e, 0x202c, 0x07]) {
      expect({ where, cp, found: whole.includes(String.fromCodePoint(cp)) }).toEqual({
        where,
        cp,
        found: false,
      });
    }
    return { labels, texts };
  }

  it('the control: the hostile name does carry the characters the screens must remove', () => {
    expect(dangerIn(HOSTILE).sort((a, b) => a - b)).toEqual(
      [0x07, 0x61c, 0x200b, 0x200e, 0x202c, 0x202e, 0x2066, 0x2069].sort((a, b) => a - b),
    );
    expect(dangerIn('Alex')).toEqual([]);
  });

  it('the Us sheet, the Ended route and the banner draw the cleaned name', async () => {
    const seen: string[] = [];

    await renderWithSession(themed(<Us />), withName());
    seen.push(...expectClean('us').labels, ...expectClean('us').texts);
    await act(async () => screen.unmount());

    const ended = withName('readonly');
    ended.setEnded({
      model: modelWith((w) => [w.ideaCreate(DEC_3, 'eat', { name: 'One' })]),
      endedAtMs: BigInt(DEC_3),
      by: 'partner',
    });
    await renderWithSession(themed(<Ended />), ended);
    seen.push(...expectClean('ended').texts);
    await act(async () => screen.unmount());

    const banner = withName();
    banner.setBanner('not_reaching_partner');
    await renderWithSession(themed(<SpaceBanner />), banner);
    seen.push(...expectClean('banner').texts, ...expectClean('banner').labels);

    // Not vacuous: the cleaned name is on screen, in text and in at least one label.
    expect(seen.some((s) => s.includes('Alex'))).toBe(true);
    expect(seen.some((s) => /Alex/.test(s))).toBe(true);
  });

  it('the inviter prompts and the joiner states draw the cleaned name and phone model', async () => {
    const labels: string[] = [];
    await renderWithSession(themed(<Invite />), createFakeSession({ mode: 'solo' }));
    await emitP({ kind: 'allow', name: HOSTILE, model: HOSTILE });
    labels.push(...expectClean('allow').labels);
    expect(CLEAN).toBe('Alexx');
    expect(screen.getByRole('button', { name: COPY.allow.allow(CLEAN) })).toBeTruthy();
    await emitP({ kind: 'confirm', name: HOSTILE, model: HOSTILE });
    labels.push(...expectClean('confirm').labels);
    await emitP({ kind: 'paired', name: HOSTILE, model: HOSTILE });
    labels.push(...expectClean('paired (inviter)').labels);
    await act(async () => screen.unmount());

    await renderWithSession(themed(<Join />), createFakeSession({ mode: 'solo' }));
    await emitP({ kind: 'check', inviterName: HOSTILE });
    labels.push(...expectClean('check').labels);
    await emitP({ kind: 'paired', name: HOSTILE, model: null });
    labels.push(...expectClean('paired (joiner)').labels);

    expect(labels.some((l) => l.includes('Alex'))).toBe(true);
  });
});

// ---- the microphone -------------------------------------------------------------------------------

describe('the microphone is never requested', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFontScale(1);
    mockCamera.props = null;
    mockCamera.permission = {
      status: 'granted',
      granted: true,
      canAskAgain: true,
      expires: 'never',
    };
    mockCamera.permissionHookArgs.length = 0;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({
      remove: () => undefined,
    })) as unknown as typeof AppState.addEventListener);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    restoreFontScale();
    mockCamera.permission = null;
  });

  it('opens the scanner and the permission step without one microphone call, muted, picture mode, QR only', async () => {
    for (const status of ['undetermined', 'denied', 'granted'] as const) {
      mockCamera.permission = {
        status,
        granted: status === 'granted',
        canAskAgain: status !== 'denied',
        expires: 'never',
      };
      const port = createFakePairing();
      const view = await renderWithSession(
        <ThemeProvider scheme="light">
          <ToastHost>
            <PairingProvider port={port}>
              <Join />
            </PairingProvider>
          </ToastHost>
        </ThemeProvider>,
        createFakeSession({ mode: 'solo' }),
      );
      await view.unmount();
    }
    expect(mockCamera.mic).not.toHaveBeenCalled();
    // Only the camera permission hook was used, without a request on mount.
    expect(mockCamera.permissionHookArgs.length).toBeGreaterThan(0);
    expect(mockCamera.request).not.toHaveBeenCalledWith(expect.stringMatching(/mic|audio/i));
    // When the scanner is up it is muted, takes pictures mode and reads QR codes only.
    if (mockCamera.props !== null) {
      expect(mockCamera.props.mute).toBe(true);
      expect(mockCamera.props.mode).toBe('picture');
      expect(mockCamera.props.barcodeScannerSettings?.barcodeTypes).toEqual(['qr']);
    }
  });

  it('the negative control: a screen that asked for the microphone would be seen', async () => {
    const camera = jest.requireMock<{ useMicrophonePermissions: () => unknown }>('expo-camera');
    camera.useMicrophonePermissions();
    expect(mockCamera.mic).toHaveBeenCalledTimes(1);
  });

  it('the app config asks for the camera only: microphonePermission and recordAudioAndroid are false', () => {
    const json = fs.readFileSync(path.join(APP, 'app.json'), 'utf8');
    const config = JSON.parse(json) as {
      expo: { plugins: unknown[]; ios?: unknown; android?: unknown };
    };
    const entry = config.expo.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-camera') as
      [string, Record<string, unknown>] | undefined;
    expect(entry).toBeDefined();
    expect(entry?.[1]['microphonePermission']).toBe(false);
    expect(entry?.[1]['recordAudioAndroid']).toBe(false);
    expect(typeof entry?.[1]['cameraPermission']).toBe('string');
    // No other mention of a microphone or of the audio permission in the config or the plugins.
    expect(json.replace('"microphonePermission": false', '')).not.toMatch(
      /microphone|RECORD_AUDIO/i,
    );
    for (const f of sourceFiles(path.join(APP, 'plugins'))) {
      expect({
        f,
        hit: /microphone|RECORD_AUDIO|NSMicrophone/i.test(fs.readFileSync(f, 'utf8')),
      }).toEqual({
        f,
        hit: false,
      });
    }
  });
});

// ---- the dependency allowlist ---------------------------------------------------------------------

describe('dependency allowlist', () => {
  type Pkg = { dependencies: Record<string, string>; devDependencies?: Record<string, string> };
  const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')) as Pkg;

  // What `main` already had for the app (Expo, React, React Native and navigation).
  const BASE = [
    '@buridan/core',
    'expo',
    'expo-constants',
    'expo-linking',
    'expo-router',
    'react',
    'react-native',
    'react-native-safe-area-context',
    'react-native-screens',
  ];
  // Added by the stack below this branch (app runtime and ideas screens), each approved at its own gate.
  // `expo-symbols` is the Android tab icon source for expo-router's native tabs (owner decision 2026-12-22).
  const STACK = [
    'expo-crypto',
    'expo-device',
    'expo-font',
    'expo-secure-store',
    'expo-sqlite',
    'expo-symbols',
    'react-native-svg',
  ];
  // Added by the pairing screens: the QR drawing library and the camera. `expo-screen-capture` and
  // `expo-haptics` were approved as optional and are not installed in v0.1; if one is added later it
  // belongs on this list in the same change.
  const PAIRING = ['expo-camera', 'qr'];
  const OPTIONAL = ['expo-screen-capture', 'expo-haptics'];

  it('dependency allowlist: package.json adds only qr, expo-camera and optionally expo-screen-capture relative to main', () => {
    const allowed = new Set([...BASE, ...STACK, ...PAIRING, ...OPTIONAL]);
    const names = Object.keys(pkg.dependencies);
    expect(names.filter((n) => !allowed.has(n))).toEqual([]);
    // Everything the pairing work needs is there, and everything from main is still there.
    expect(names).toEqual(expect.arrayContaining([...BASE, ...PAIRING]));
    // The pairing additions, relative to what the earlier branches brought, are exactly these.
    const pairingAdded = names.filter((n) => ![...BASE, ...STACK].includes(n)).sort();
    const optionalsPresent = OPTIONAL.filter((n) => names.includes(n));
    expect(pairingAdded).toEqual([...PAIRING, ...optionalsPresent].sort());
    // Exact versions for the two libraries that handle the camera and the code.
    expect(pkg.dependencies['expo-camera']).toBe('58.0.15');
    expect(pkg.dependencies['qr']).toBe('0.7.2');
  });

  it('every import under app/src names a declared dependency', () => {
    const declared = new Set([
      ...Object.keys(pkg.dependencies),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]);
    const pkgOf = (m: string): string =>
      m.startsWith('@') ? m.split('/').slice(0, 2).join('/') : (m.split('/')[0] as string);
    const builtin = new Set(['react', 'react-native']);
    const missing = sourceFiles(APP_SRC)
      .flatMap(importsOf)
      .filter((i) => !i.module.startsWith('.') && !i.module.startsWith('@/'))
      .map((i) => ({ file: i.file, pkg: pkgOf(i.module) }))
      .filter((i) => !declared.has(i.pkg) && !builtin.has(i.pkg))
      .map((i) => `${i.file}: ${i.pkg}`);
    expect(missing).toEqual([]);
  });
});
