// Everything the session needs from the phone, as one value (app-runtime design 6.1). The real
// one is built from the adapters in this folder; tests build one from fakes. The session never
// reaches past it, so a test of the boot logic touches no native module.

import { AppState } from 'react-native';
import type {
  Clock,
  OpenSocket,
  Random,
  RelayHttp,
  Scheduler,
  SecretVault,
  SqlDb,
  Timer,
} from '@buridan/core';
import { ensureSqliteDirectoryExcluded } from './backup';
import { systemClock } from './clock';
import { deviceModel } from './device-info';
import { rnOpenSocket } from './open-socket';
import { expoRandom } from './random';
import { fetchRelayHttp } from './relay-http';
import { appScheduler } from './scheduler';
import { expoSecretVault } from './secret-vault';
import { expoSqlDb } from './sql-db';
import { appTimer } from './timer';
import type { AppStateLike } from './timer';

/** The one database file of the app. */
export const DATABASE_NAME = 'buridan.db';

export type Platform = {
  vault: SecretVault;
  /** Keeps the database directory out of backups; throws when it could not (fail closed). */
  ensureBackupExcluded(): Promise<void>;
  /** Opens the database. Called only after `ensureBackupExcluded` resolved. */
  openDb(): Promise<SqlDb>;
  random: Random;
  clock: Clock;
  /** A new Timer; each sync client gets its own. */
  newTimer(): Timer;
  http: RelayHttp;
  openSocket: OpenSocket;
  scheduler: Scheduler;
  deviceModel(): string;
  /**
   * React Native's AppState. The session listens for the whole of its life and tells the pairing
   * session, the sync client and the relay sockets when the app leaves and returns.
   */
  appState: AppStateLike;
};

export function realPlatform(): Platform {
  const clock = systemClock();
  return {
    vault: expoSecretVault(),
    ensureBackupExcluded: ensureSqliteDirectoryExcluded,
    openDb: () => expoSqlDb(DATABASE_NAME),
    random: expoRandom(),
    clock,
    newTimer: () => appTimer(AppState, clock),
    http: fetchRelayHttp(),
    openSocket: rnOpenSocket,
    scheduler: appScheduler(),
    deviceModel,
    appState: AppState,
  };
}
