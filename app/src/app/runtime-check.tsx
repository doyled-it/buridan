// The runtime check: a debug route for the on-device gates of the app runtime (design 6.3 and 10).
// It exists only in a build made with EXPO_PUBLIC_RUNTIME_CHECK=1. Without the flag Metro's
// blockList (metro.config.js) hides this file, so it is in neither the route tree nor the bundle.
// Plain text and plain buttons; it is not a screen of the product.
import { createDeviceKeys } from '@buridan/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLaunch } from '../runtime/session-context';
import {
  SCRATCH_DB_NAME,
  addTestIdeas,
  readKillTestReport,
  runAtomicityTest,
  runColdStartTest,
  runScrubCheck,
  stageKillTest,
  timeSignatures,
} from '../runtime/self-test';

/** Ends the process in a release build (an uncaught fatal JS error). In a debug build it only shows
 * the red screen, and the test text tells the tester to force-stop the app. */
function crashTheProcess(): void {
  const utils = (globalThis as { ErrorUtils?: { reportFatalError(e: Error): void } }).ErrorUtils;
  utils?.reportFatalError(new Error('runtime check: staged kill'));
}

function errorLabel(e: unknown): string {
  return e instanceof Error ? e.name : 'error';
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{ paddingVertical: 12 }}
    >
      <Text>{label}</Text>
    </Pressable>
  );
}

export default function RuntimeCheck() {
  const { session, platform, openNamedDb, databaseImage } = useLaunch();
  const [, rerender] = useState(0);
  const [results, setResults] = useState<string[]>([]);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [ideaCount, setIdeaCount] = useState(0);
  const [progress, setProgress] = useState<string | null>(null);
  const bulkBusy = useRef(false);

  const say = useCallback((line: string) => setResults((r) => [...r, line]), []);

  useEffect(
    () =>
      session.subscribe(() => {
        setIdeaCount(session.model().ideas.size);
        rerender((n) => n + 1);
      }),
    [session],
  );

  useEffect(() => {
    setIdeaCount(session.model().ideas.size);
  }, [session]);

  // The report of a kill test staged before the last launch.
  useEffect(() => {
    let live = true;
    openNamedDb(SCRATCH_DB_NAME)
      .then(readKillTestReport)
      .then(
        (report) => {
          if (live && report !== 'not_run') say(`Kill test, after the relaunch: ${report}`);
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [openNamedDb, say]);

  /** Any action but the wipe cancels a pending wipe confirmation. */
  function act(run: () => Promise<void>): () => void {
    return () => {
      setConfirmWipe(false);
      run().catch((e: unknown) => say(`Failed: ${errorLabel(e)}`));
    };
  }

  /** Bulk test ideas: chunks of 25, a progress line, stops and names the code at the first failure. */
  function bulkAdd(count: number): () => void {
    return act(async () => {
      if (bulkBusy.current) return;
      bulkBusy.current = true;
      try {
        const r = await addTestIdeas({
          session,
          count,
          firstNameNumber: session.model().ideas.size + 1,
          onProgress: (written, total) => setProgress(`Adding test ideas: ${written} of ${total}`),
        });
        setProgress(null);
        say(
          r.ok
            ? `Added ${r.written} test ideas`
            : `Test ideas stopped after ${r.written} of ${count}: ${r.code}`,
        );
      } finally {
        bulkBusy.current = false;
      }
    });
  }

  const boot = session.boot;
  const deviceId = session.self().deviceId.slice(0, 8);

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: 24 }}>
        <Text accessibilityRole="header">Runtime check</Text>
        <Text>{`Boot state: ${boot}`}</Text>
        <Text>{`Mode: ${session.mode}`}</Text>
        <Text>{`Device id: ${deviceId === '' ? 'none' : deviceId}`}</Text>
        <Text>{`Ideas: ${ideaCount}`}</Text>

        {boot === 'first_launch' || boot === 'keys_present_db_empty' ? (
          <Button
            label="Create identity"
            onPress={act(async () => {
              await session.createIdentity('Runtime check');
              say('Identity created');
            })}
          />
        ) : null}

        <Button
          label="Add test idea"
          onPress={act(async () => {
            const n = session.model().ideas.size + 1;
            const draft = session.drafts().ideaCreate(Number(session.nowMs()), 'eat', {
              name: `Test idea ${n}`,
            });
            const r = await session.write(draft);
            say(r.ok ? 'Test idea added' : `Test idea not added: ${r.reason}`);
          })}
        />

        <Button label="Add 500 test ideas" onPress={bulkAdd(500)} />
        <Button label="Add 5000 test ideas" onPress={bulkAdd(5000)} />
        {progress === null ? null : <Text accessibilityLiveRegion="polite">{progress}</Text>}

        <Button
          label="Run store atomicity test"
          onPress={act(async () => {
            const db = await openNamedDb(SCRATCH_DB_NAME);
            say(`Atomicity test: ${await runAtomicityTest(db)}`);
          })}
        />

        <Button
          label="Stage the kill test"
          onPress={act(async () => {
            const db = await openNamedDb(SCRATCH_DB_NAME);
            say(
              'Kill test staged. The app should now close. If it does not, force-stop it, then open it again.',
            );
            await stageKillTest(db, crashTheProcess);
          })}
        />

        <Button
          label="Seed 5000 ideas and time a cold start"
          onPress={act(async () => {
            say('Seeding 5000 ideas');
            const r = await runColdStartTest({
              openDb: () => openNamedDb(SCRATCH_DB_NAME),
              now: () => performance.now(),
            });
            say(
              `Cold start: ${r.coldStartMs.toFixed(0)} ms for ${r.ideas} ideas (${r.skipped} skipped, seeding ${r.seedMs.toFixed(0)} ms)`,
            );
          })}
        />

        <Button
          label="Time 100 signatures (seed read cost)"
          onPress={act(async () => {
            if (session.boot !== 'normal') {
              say('Create an identity first');
              return;
            }
            const r = await timeSignatures({
              keys: createDeviceKeys(platform.vault, 'device'),
              vault: platform.vault,
              now: () => performance.now(),
            });
            say(
              `${r.count} signatures: ${r.signMs.toFixed(0)} ms (${r.perSignatureMs.toFixed(1)} ms each); ${r.count} bare seed reads: ${r.readMs.toFixed(0)} ms`,
            );
          })}
        />

        <Button
          label="Wipe this copy"
          onPress={() => {
            if (!confirmWipe) {
              setConfirmWipe(true);
              return;
            }
            setConfirmWipe(false);
            session
              .deleteThisCopy()
              .then(() => say('Wiped. Back to first launch.'))
              .catch((e: unknown) => say(`Wipe failed: ${errorLabel(e)}`));
          }}
        />
        {confirmWipe ? (
          <Text>Tap Wipe this copy again to delete everything on this phone.</Text>
        ) : null}

        <Button
          label="Scrub check"
          onPress={act(async () => {
            say('Scrub check running');
            const r = await runScrubCheck({
              openDb: () => openNamedDb(SCRATCH_DB_NAME),
              image: () => databaseImage(SCRATCH_DB_NAME),
              random: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
              now: () => performance.now(),
            });
            const row = (name: string, s: typeof r.archive) =>
              `${name}: control ${s.markerInImageBefore ? 'ok' : 'MISSING'}, key ${s.markerInImageAfter ? 'FOUND' : 'gone'}, name ${s.nameInImageAfter ? 'FOUND' : 'gone'}, log frames ${s.walFramesAfter}`;
            say(row('Start a new list', r.archive));
            say(row('Wipe', r.wipe));
            say(
              `Scrub: ${r.pass ? 'pass' : 'FAIL'} (${r.scrubMs.toFixed(0)} ms for ${r.ideas} ideas, ${r.freelistPagesAfter} free pages)`,
            );
          })}
        />

        {results.map((line, i) => (
          <Text key={i}>{line}</Text>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}
