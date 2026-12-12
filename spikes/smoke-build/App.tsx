import * as Application from 'expo-application';
import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';

import {
  evaluateExtensionKeychain,
  evaluateExtensionWrite,
  evaluatePushReceived,
  evaluatePushToken,
  evaluateSecretStore,
  evaluateShareImported,
  overall,
  type Check,
  type CheckState,
  type ExtensionProbe,
} from './src/checks';
import { SECRET_VALUE } from './src/identity';
import type { InboxItem } from './src/inbox';
import { resetInbox, syncInbox } from './src/inboxStore';
import {
  clearLaunchPush,
  installForegroundHandler,
  readLaunchPush,
  registerForPushAsync,
  subscribeToPushes,
  type ReceivedPush,
} from './src/push';
import { runSecretStoreCheck } from './src/secret';
import { deleteExtensionProbe, reachableAppGroups, readExtensionProbe } from './src/sharedContainer';

installForegroundHandler();

type Identity = {
  bundleId: string;
  androidPackage: string;
  appleTeamId: string;
  appGroupId: string;
  extensionBundleId: string;
  keychainAccessGroup: string;
  unset: { easProjectId: boolean };
};

function readIdentity(): Identity | null {
  const raw = Constants.expoConfig?.extra?.identity as Identity | undefined;
  return raw ?? null;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export default function App() {
  const dark = useColorScheme() === 'dark';
  const colors = dark ? darkColors : lightColors;
  const identity = useMemo(readIdentity, []);
  const isIos = Platform.OS === 'ios';

  const [token, setToken] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [received, setReceived] = useState<ReceivedPush | null>(null);
  const [secretRead, setSecretRead] = useState<string | null>(null);
  const [secretError, setSecretError] = useState<string | null>(null);
  const [probe, setProbe] = useState<ExtensionProbe | null>(null);
  const [copied, setCopied] = useState(false);

  const [items, setItems] = useState<InboxItem[]>([]);
  const [unreadable, setUnreadable] = useState(0);

  const registerPush = useCallback(async () => {
    setPushError(null);
    try {
      setToken(await registerForPushAsync());
    } catch (e) {
      setPushError(message(e));
    }
  }, []);

  const runSecret = useCallback(async () => {
    setSecretError(null);
    try {
      setSecretRead(await runSecretStoreCheck(identity?.keychainAccessGroup ?? ''));
    } catch (e) {
      setSecretError(message(e));
    }
  }, [identity]);

  const builtAt = (Constants.expoConfig?.extra?.builtAt as string | undefined) ?? null;

  const loadProbe = useCallback(async () => {
    if (!isIos || !identity) return;
    try {
      setProbe(await readExtensionProbe(identity.appGroupId));
    } catch {
      setProbe(null);
    }
  }, [isIos, identity]);

  useEffect(() => {
    void registerPush();
    void runSecret();
    void loadProbe();
    // A tap that launched the app from a killed state counts as a received push.
    void readLaunchPush().then((p) => p && setReceived(p)).catch(() => undefined);
    return subscribeToPushes(setReceived);
  }, [registerPush, runSecret, loadProbe]);

  // Old results survive installing a new build over the old one (shared payloads and the probe file live
  // in the app group). Reset clears them so only a fresh test can produce PASS.
  const resetResults = useCallback(async () => {
    try {
      if (isIos && identity) deleteExtensionProbe(identity.appGroupId);
    } catch {
      // nothing to delete
    }
    if (identity) resetInbox(identity.appGroupId);
    setItems([]);
    setUnreadable(0);
    await clearLaunchPush().catch(() => undefined);
    setReceived(null);
    setProbe(null);
    await runSecret();
  }, [isIos, identity, runSecret]);

  // A share opens the app: re-read both the payload and the extension probe.
  const loadInbox = useCallback(async () => {
    if (!identity) return;
    try {
      const result = await syncInbox(identity.appGroupId);
      setItems(result.items);
      setUnreadable(result.unreadable);
    } catch {
      // Keep what is shown: a failed sync must never hide an earlier result.
    }
  }, [identity]);

  // The share extension (or Android share activity) saves into the inbox WITHOUT opening this app, so the
  // app imports the inbox at launch and every time it comes to the foreground.
  useEffect(() => {
    void loadInbox();
    void loadProbe();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void loadInbox();
        void loadProbe();
      }
    });
    return () => sub.remove();
  }, [loadInbox, loadProbe]);

  const checks: Check[] = [
    evaluatePushToken(token, pushError),
    evaluatePushReceived(received),
    evaluateSecretStore(Platform.OS, SECRET_VALUE, secretRead, secretError),
    evaluateShareImported(items, builtAt),
    ...(isIos ? [evaluateExtensionWrite(probe, builtAt), evaluateExtensionKeychain(probe, SECRET_VALUE, builtAt)] : []),
  ];

  const copyToken = async () => {
    if (!token) return;
    await Clipboard.setStringAsync(token);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const info: [string, string][] = [
    ['App version', `${Application.nativeApplicationVersion ?? '?'} (build ${Application.nativeBuildVersion ?? '?'})`],
    ['Expo SDK', Constants.expoConfig?.sdkVersion ?? '?'],
    ['Built at', builtAt ?? '?'],
    ['Platform', `${Platform.OS} ${String(Platform.Version)}`],
    ['Device', Device.modelName ?? '?'],
    ['Application id', Application.applicationId ?? '?'],
    ['Team id', identity?.appleTeamId ?? '?'],
    ['App group', identity?.appGroupId ?? '?'],
    ['Groups reachable', isIos ? reachableAppGroups().join(', ') || 'none' : 'n/a'],
    ['Extension id', identity?.extensionBundleId ?? '?'],
    ['Keychain group', identity?.keychainAccessGroup ?? '?'],
  ];
  const unsetValues = identity
    ? Object.entries(identity.unset).filter(([, v]) => v).map(([k]) => k)
    : [];

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.title, { color: colors.text }]}>Buridan smoke build</Text>
        <Banner state={overall(checks)} colors={colors} />

        {unsetValues.length > 0 && (
          <Text style={[styles.warn, { color: colors.warn }]}>
            Not set yet: {unsetValues.join(', ')}.
          </Text>
        )}

        {checks.map((c) => (
          <CheckRow key={c.id} check={c} colors={colors} />
        ))}

        <Text style={[styles.section, { color: colors.text }]}>Push token</Text>
        <Text selectable style={[styles.mono, { color: colors.text, backgroundColor: colors.card }]}>
          {token ?? pushError ?? 'none yet'}
        </Text>
        <View style={styles.buttons}>
          <Button label={copied ? 'Copied' : 'Copy token'} onPress={copyToken} disabled={!token} colors={colors} />
          <Button label="Retry push" onPress={registerPush} colors={colors} />
        </View>

        <Text style={[styles.section, { color: colors.text }]}>Imported from the inbox</Text>
        {unreadable > 0 && (
          <Text style={[styles.warn, { color: colors.warn }]}>{unreadable} inbox file(s) could not be read.</Text>
        )}
        {items.length === 0 ? (
          <Text style={{ color: colors.sub }}>Nothing yet.</Text>
        ) : (
          items.map((p) => (
            <Text key={p.id} selectable style={[styles.mono, { color: colors.text, backgroundColor: colors.card }]}>
              {p.name}{'\n'}{p.kind}: {p.value}{'\n'}saved {p.savedAt}
            </Text>
          ))
        )}
        <View style={styles.buttons}>
          <Button label="Re-read" onPress={() => { void loadInbox(); void loadProbe(); }} colors={colors} />
          <Button label="Reset results" onPress={() => void resetResults()} colors={colors} />
        </View>

        <Text style={[styles.section, { color: colors.text }]}>Build information</Text>
        {info.map(([k, v]) => (
          <View key={k} style={styles.infoRow}>
            <Text style={{ color: colors.sub, width: 120 }}>{k}</Text>
            <Text selectable style={{ color: colors.text, flex: 1 }}>{v}</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

type Colors = typeof lightColors;

function stateColor(state: CheckState, c: Colors): string {
  return state === 'pass' ? c.pass : state === 'fail' ? c.fail : c.pending;
}

function stateLabel(state: CheckState): string {
  return state === 'pass' ? 'PASS' : state === 'fail' ? 'FAIL' : 'WAITING';
}

function Banner({ state, colors }: { state: CheckState; colors: Colors }) {
  return (
    <View style={[styles.banner, { backgroundColor: stateColor(state, colors) }]}>
      <Text style={styles.bannerText}>
        {state === 'pass' ? 'ALL CHECKS PASS' : state === 'fail' ? 'SOMETHING FAILED' : 'CHECKS STILL WAITING'}
      </Text>
    </View>
  );
}

function CheckRow({ check, colors }: { check: Check; colors: Colors }) {
  return (
    <View style={[styles.row, { backgroundColor: colors.card }]}>
      <View style={[styles.pill, { backgroundColor: stateColor(check.state, colors) }]}>
        <Text style={styles.pillText}>{stateLabel(check.state)}</Text>
      </View>
      <View style={styles.rowBody}>
        <Text style={[styles.rowTitle, { color: colors.text }]}>{check.title}</Text>
        <Text style={{ color: colors.sub }}>{check.detail}</Text>
      </View>
    </View>
  );
}

function Button(props: { label: string; onPress: () => void; disabled?: boolean; colors: Colors }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
      style={[styles.button, { backgroundColor: props.colors.button, opacity: props.disabled ? 0.4 : 1 }]}
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

const lightColors = {
  bg: '#f4f4f6', card: '#ffffff', text: '#111114', sub: '#55555d',
  pass: '#1a7f37', fail: '#c4281c', pending: '#6b6b75', warn: '#9a5b00', button: '#2b4eff',
};
const darkColors = {
  bg: '#0c0c0f', card: '#1a1a20', text: '#f2f2f5', sub: '#a3a3ad',
  pass: '#2ea043', fail: '#e5484d', pending: '#7a7a85', warn: '#f0b429', button: '#4c6bff',
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 16, paddingTop: 64, paddingBottom: 48, gap: 10 },
  title: { fontSize: 26, fontWeight: '700' },
  banner: { borderRadius: 12, padding: 14, alignItems: 'center' },
  bannerText: { color: '#fff', fontSize: 18, fontWeight: '800', letterSpacing: 0.5 },
  warn: { fontWeight: '600' },
  row: { flexDirection: 'row', gap: 12, padding: 12, borderRadius: 12, alignItems: 'flex-start' },
  rowBody: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 17, fontWeight: '600' },
  pill: { borderRadius: 8, paddingVertical: 4, paddingHorizontal: 8, minWidth: 74, alignItems: 'center' },
  pillText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  section: { fontSize: 18, fontWeight: '700', marginTop: 14 },
  mono: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), padding: 10, borderRadius: 10, fontSize: 13 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14 },
  buttonText: { color: '#fff', fontWeight: '700' },
  infoRow: { flexDirection: 'row', gap: 8 },
});
