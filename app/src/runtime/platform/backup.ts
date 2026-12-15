// Keeps the SQLite directory out of iOS backups (app-runtime design 9, owner decision D2). The
// database holds the couple key, so a backup copy of it is a leak.
//
// - iOS: the local module sets NSURLIsExcludedFromBackupKey on expo-sqlite's default directory
//   (creating it first if it is missing). Apple applies the flag to everything under a directory,
//   so `-wal` and `-shm` are covered. The flag is lost if the directory is recreated, so boot calls
//   this before the database opens, on every launch. It is idempotent.
// - The flag is read back. If it did not take, this throws, and the boot code must not open the
//   database: failing closed beats a couple key in a backup.
// - Android: nothing to do here. The manifest and data extraction rules (plugins/with-no-backup.js)
//   exclude the database, so this resolves at once.
// - Errors carry fixed messages. The directory path is never put in a message or a log.

import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';
import { excludeFromBackup, isExcludedFromBackup } from '../../../modules/buridan-backup';

export async function ensureSqliteDirectoryExcluded(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  const directory = SQLite.defaultDatabaseDirectory;
  if (typeof directory !== 'string' || directory.length === 0) {
    throw new Error('backup exclusion: no database directory');
  }
  excludeFromBackup(directory);
  if (!isExcludedFromBackup(directory)) {
    throw new Error('backup exclusion not applied');
  }
}
