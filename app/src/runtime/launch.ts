// The one launch of the app (app-runtime design 6.8): the AppSession is created once, before any
// screen, and every screen reads the same one. A launcher holds the pending promise, so two callers
// (a re-render, a second effect run) share one boot and never open the database twice. A boot that
// threw is forgotten, so "Try again" starts a fresh one.
//
// The platform polyfill comes first, before anything that reaches `@buridan/core`.

import './crypto-polyfill';

import type { SqlDb } from '@buridan/core';
import { createAppSession } from './app-session';
import type { AppSession } from './app-session';
import { runtimeConfig } from './config';
import { realPlatform } from './platform/compose';
import type { Platform } from './platform/compose';
import { expoSqlDb } from './platform/sql-db';

/** What a screen may use: the session, and the platform for the debug route only. */
export type Launch = {
  session: AppSession;
  platform: Platform;
  /**
   * Opens another database file in the app's SQLite directory, which is excluded from backups.
   * Used by the debug route's scratch file and by UI-only state (such as starter-stack progress),
   * never to hold keys, secrets or idea content, and never the real store file.
   */
  openNamedDb(name: string): Promise<SqlDb>;
};

export type Launcher = {
  /** The one launch. Resolves to the same value on every call until `relaunch`. */
  launch(): Promise<Launch>;
  /** Stops the current session (best effort) and boots a new one. */
  relaunch(): Promise<Launch>;
};

export function createLauncher(make: () => Promise<Launch>): Launcher {
  let pending: Promise<Launch> | null = null;

  function launch(): Promise<Launch> {
    if (pending === null) {
      const mine = make();
      pending = mine;
      // A boot that threw is not kept; the next call tries again.
      mine.catch(() => {
        if (pending === mine) pending = null;
      });
    }
    return pending;
  }

  async function relaunch(): Promise<Launch> {
    const old = pending;
    pending = null;
    if (old !== null) {
      try {
        await (await old).session.stop();
      } catch {
        // The old session may never have booted; a new one starts either way.
      }
    }
    return launch();
  }

  return { launch, relaunch };
}

async function makeRealLaunch(): Promise<Launch> {
  const platform = realPlatform();
  const session = await createAppSession({ platform, config: runtimeConfig() });
  return { session, platform, openNamedDb: (name) => expoSqlDb(name) };
}

/** The app's launcher. Only `_layout` starts it. */
export const appLauncher: Launcher = createLauncher(makeRealLaunch);
