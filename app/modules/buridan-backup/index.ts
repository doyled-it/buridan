// The JS side of the local BuridanBackup module (iOS only; see ios/BuridanBackupModule.swift).
// It imports `requireOptionalNativeModule` from `expo`, which the app already depends on, so no
// package is added. On Android there is no native module: the functions throw, and the caller
// (`ensureSqliteDirectoryExcluded`) never calls them there because Android excludes the database
// through its manifest and data extraction rules instead.

import { requireOptionalNativeModule } from 'expo';

interface BuridanBackupNative {
  excludeFromBackup(directoryPath: string): void;
  isExcludedFromBackup(path: string): boolean;
}

const native = requireOptionalNativeModule<BuridanBackupNative>('BuridanBackup');

function requireNative(): BuridanBackupNative {
  if (native === null) throw new Error('BuridanBackup is not available on this platform');
  return native;
}

/** Creates the directory if absent and excludes it, and everything under it, from backups. */
export function excludeFromBackup(directoryPath: string): void {
  requireNative().excludeFromBackup(directoryPath);
}

/** Reads the flag back. A path that does not exist throws. */
export function isExcludedFromBackup(path: string): boolean {
  return requireNative().isExcludedFromBackup(path);
}
