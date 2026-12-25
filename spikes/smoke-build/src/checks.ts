// Pure helpers that turn raw results into PASS/FAIL rows. No React Native imports, so they are unit tested in Node.
import { isBefore, isStaleItem, type InboxItem } from './inbox';

export type CheckState = 'pass' | 'fail' | 'pending';

export type Check = {
  id: string;
  title: string;
  state: CheckState;
  detail: string;
};

export type KeychainRead = { status: number; value?: string };

export type ExtensionProbe = {
  ranAt: string;
  sharedCount: number;
  keychainGroup: string;
  withGroup: KeychainRead;
  withoutGroup: KeychainRead;
};


const PUSH_TOKEN_RE = /^Expo(nent)?PushToken\[[^\]]+\]$/;

export function evaluatePushToken(token: string | null, error: string | null): Check {
  const base = { id: 'push-token', title: 'Push token' };
  if (error) return { ...base, state: 'fail', detail: error };
  if (!token) return { ...base, state: 'pending', detail: 'Waiting for permission and token.' };
  if (!PUSH_TOKEN_RE.test(token)) return { ...base, state: 'fail', detail: 'Unexpected token format.' };
  return { ...base, state: 'pass', detail: 'Expo push token obtained. Send a push with scripts/send-push.mjs.' };
}

export function evaluatePushReceived(received: { title: string; at: string } | null): Check {
  const base = { id: 'push-received', title: 'Push arrived' };
  if (!received) return { ...base, state: 'pending', detail: 'No push seen yet. Send one with the token above.' };
  return { ...base, state: 'pass', detail: `Received "${received.title}" at ${received.at}.` };
}

export function evaluateSecretStore(
  platform: string,
  written: string,
  readBack: string | null,
  error: string | null
): Check {
  const base = { id: 'secret-store', title: `Secret store (${platform})` };
  if (error) return { ...base, state: 'fail', detail: error };
  if (readBack === null) return { ...base, state: 'pending', detail: 'Not run yet.' };
  if (readBack !== written) return { ...base, state: 'fail', detail: 'Read back a different value.' };
  return { ...base, state: 'pass', detail: 'Wrote and read back a value with expo-secure-store.' };
}

export function evaluateShareImported(items: readonly InboxItem[], builtAt: string | null): Check {
  const base = { id: 'share-imported', title: 'Saved from share sheet, imported by app' };
  const fresh = items.filter((i) => !isStaleItem(i, builtAt));
  if (fresh.length === 0) {
    const detail =
      items.length > 0
        ? 'Only items from an older build. Tap Reset results, then share and tap Save again.'
        : 'Share text or a link to Buridan Smoke from another app, tap Save, then come back here.';
    return { ...base, state: 'pending', detail };
  }
  const first = fresh[0] as InboxItem;
  return {
    ...base,
    state: 'pass',
    detail: `${fresh.length} item(s). Newest: "${first.name}" (${first.kind}), saved ${first.savedAt}.`,
  };
}

function isRead(v: unknown): v is KeychainRead {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return typeof r.status === 'number' && (r.value === undefined || typeof r.value === 'string');
}

export function parseProbe(text: string): ExtensionProbe | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.ranAt !== 'string' ||
    typeof r.sharedCount !== 'number' ||
    typeof r.keychainGroup !== 'string' ||
    !isRead(r.withGroup) ||
    !isRead(r.withoutGroup)
  ) {
    return null;
  }
  return {
    ranAt: r.ranAt,
    sharedCount: r.sharedCount,
    keychainGroup: r.keychainGroup,
    withGroup: r.withGroup,
    withoutGroup: r.withoutGroup,
  };
}

/**
 * A probe written before this build was made is left over from an older install: the app group container
 * survives installing a new build over the old one.
 */
export function isStaleProbe(probe: ExtensionProbe, builtAt: string | null): boolean {
  return isBefore(probe.ranAt, builtAt);
}

function staleDetail(probe: ExtensionProbe): string {
  return `Left over from an older build (ran ${probe.ranAt}). Tap Reset results, then share again.`;
}

/** The extension ran and wrote a file into the app group container, which the app could read. */
export function evaluateExtensionWrite(probe: ExtensionProbe | null, builtAt: string | null = null): Check {
  const base = { id: 'extension-container', title: 'Extension wrote to shared container' };
  if (probe && isStaleProbe(probe, builtAt)) return { ...base, state: 'pending', detail: staleDetail(probe) };
  if (!probe) return { ...base, state: 'pending', detail: 'No probe file yet. Share something to this app on iPhone first.' };
  return { ...base, state: 'pass', detail: `Extension ran at ${probe.ranAt} and the app read its file.` };
}

/** The share extension read the keychain item the main app wrote into the access group. */
export function evaluateExtensionKeychain(
  probe: ExtensionProbe | null,
  expected: string,
  builtAt: string | null = null
): Check {
  const base = { id: 'extension-keychain', title: 'Extension read shared keychain item' };
  if (probe && isStaleProbe(probe, builtAt)) return { ...base, state: 'pending', detail: staleDetail(probe) };
  if (!probe) return { ...base, state: 'pending', detail: 'Needs a share on iPhone first.' };
  if (probe.keychainGroup === '' || probe.keychainGroup.includes('$(')) {
    return { ...base, state: 'fail', detail: `Extension Info.plist group was not expanded: "${probe.keychainGroup}".` };
  }
  if (probe.withGroup.status !== 0) {
    return {
      ...base,
      state: 'fail',
      detail: `Keychain status ${probe.withGroup.status} for group ${probe.keychainGroup}. Without group: status ${probe.withoutGroup.status}.`,
    };
  }
  if (probe.withGroup.value !== expected) {
    return { ...base, state: 'fail', detail: 'Extension read a different value than the app wrote.' };
  }
  return { ...base, state: 'pass', detail: `Read the same secret in group ${probe.keychainGroup}.` };
}

export function overall(checks: readonly Check[]): CheckState {
  if (checks.some((c) => c.state === 'fail')) return 'fail';
  if (checks.some((c) => c.state === 'pending')) return 'pending';
  return 'pass';
}
