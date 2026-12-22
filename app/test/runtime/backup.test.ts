import { Platform } from 'react-native';
import withNoBackup from '../../plugins/with-no-backup';
import {
  fs,
  makeProject,
  path,
  read,
  runPlugins,
  SECURE_STORE_RULES_FIXTURE,
} from './plugin-fixture';

const mockEvents: string[] = [];
const mockSqlite = { directory: '/var/mobile/App/Documents/SQLite' as string | undefined };
const mockNative = { excluded: new Set<string>(), applies: true };

jest.mock('expo-sqlite', () => ({
  __esModule: true,
  get defaultDatabaseDirectory() {
    return mockSqlite.directory;
  },
  openDatabaseAsync: jest.fn(async () => {
    mockEvents.push('open');
    return {};
  }),
}));

jest.mock('../../modules/buridan-backup', () => ({
  __esModule: true,
  excludeFromBackup: jest.fn((directoryPath: string) => {
    mockEvents.push(`exclude:${directoryPath}`);
    if (mockNative.applies) mockNative.excluded.add(directoryPath);
  }),
  isExcludedFromBackup: jest.fn((target: string) => mockNative.excluded.has(target)),
}));

// Imported after the mocks are declared (jest hoists jest.mock above the imports).
import * as SQLite from 'expo-sqlite';
import * as backupModule from '../../modules/buridan-backup';
import { ensureSqliteDirectoryExcluded } from '../../src/runtime/platform/backup';

const DB_DIR = '/var/mobile/App/Documents/SQLite';

beforeEach(() => {
  mockEvents.length = 0;
  mockSqlite.directory = DB_DIR;
  mockNative.excluded.clear();
  mockNative.applies = true;
  jest.clearAllMocks();
});

describe('the Android no-backup plugin', () => {
  it('the Android plugin writes allowBackup false and the extraction rules', async () => {
    const project = makeProject();
    await runPlugins(project, (config) => withNoBackup(config));

    const manifest = read(project.manifestPath);
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).not.toContain('android:allowBackup="true"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/buridan_data_extraction_rules"');
    expect(manifest).toContain('android:fullBackupContent="@xml/buridan_backup_rules"');
    // The rest of the application element is left alone.
    expect(manifest).toContain('android:name=".MainApplication"');
    expect(manifest).toContain('android:name="android.permission.INTERNET"');

    const extraction = read(path.join(project.xmlDir, 'buridan_data_extraction_rules.xml'));
    const legacy = read(path.join(project.xmlDir, 'buridan_backup_rules.xml'));
    const excludes = [
      '<exclude domain="database" path="." />',
      '<exclude domain="file" path="SQLite" />',
      '<exclude domain="sharedpref" path="SecureStore.xml" />',
    ];
    for (const exclude of excludes) {
      expect(legacy).toContain(exclude);
      // Cloud backup and device transfer each carry the full list.
      expect(extraction.split(exclude)).toHaveLength(3);
    }
    expect(extraction).toContain('<cloud-backup>');
    expect(extraction).toContain('<device-transfer>');
    expect(legacy).toContain('<full-backup-content>');
  });

  it('is idempotent: a second run, or the plugin applied twice, changes nothing', async () => {
    const project = makeProject();
    await runPlugins(project, (config) => withNoBackup(config));
    const manifestOnce = read(project.manifestPath);
    const filesOnce = fs.readdirSync(project.xmlDir).sort();
    const extractionOnce = read(path.join(project.xmlDir, 'buridan_data_extraction_rules.xml'));

    await runPlugins(project, (config) => withNoBackup(withNoBackup(config)));

    expect(read(project.manifestPath)).toBe(manifestOnce);
    expect(manifestOnce.match(/android:allowBackup=/g)).toHaveLength(1);
    expect(manifestOnce.match(/android:dataExtractionRules=/g)).toHaveLength(1);
    expect(manifestOnce.match(/android:fullBackupContent=/g)).toHaveLength(1);
    expect(fs.readdirSync(project.xmlDir).sort()).toEqual(filesOnce);
    expect(read(path.join(project.xmlDir, 'buridan_data_extraction_rules.xml'))).toBe(
      extractionOnce,
    );
  });

  it('leaves other res/xml files (the secure-store rules) untouched and has no variant gate', async () => {
    const project = makeProject();
    const previous = process.env.BURIDAN_DEV_RELAY;
    delete process.env.BURIDAN_DEV_RELAY;
    try {
      await runPlugins(project, (config) => withNoBackup(config));
    } finally {
      if (previous !== undefined) process.env.BURIDAN_DEV_RELAY = previous;
    }
    expect(read(path.join(project.xmlDir, 'secure_store_backup_rules.xml'))).toBe(
      SECURE_STORE_RULES_FIXTURE,
    );
    expect(read(project.manifestPath)).toContain('android:allowBackup="false"');
  });

  it('replaces rules another plugin attached, so the database stays excluded', async () => {
    const project = makeProject();
    fs.writeFileSync(
      project.manifestPath,
      read(project.manifestPath).replace(
        'android:allowBackup="true"',
        'android:allowBackup="true" android:fullBackupContent="@xml/secure_store_backup_rules" android:dataExtractionRules="@xml/secure_store_data_extraction_rules"',
      ),
    );
    await runPlugins(project, (config) => withNoBackup(config));
    const manifest = read(project.manifestPath);
    expect(manifest).toContain('android:fullBackupContent="@xml/buridan_backup_rules"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/buridan_data_extraction_rules"');
    expect(manifest).not.toContain('secure_store');
  });
});

describe('ensureSqliteDirectoryExcluded', () => {
  it('ensureSqliteDirectoryExcluded calls the module before the first open and is idempotent', async () => {
    await ensureSqliteDirectoryExcluded();
    // The boot code opens the database only after this resolves.
    await SQLite.openDatabaseAsync('buridan.db');
    expect(mockEvents).toEqual([`exclude:${DB_DIR}`, 'open']);
    expect(backupModule.excludeFromBackup).toHaveBeenCalledWith(DB_DIR);

    // Every boot calls it again: same directory, same result, no error.
    await expect(ensureSqliteDirectoryExcluded()).resolves.toBeUndefined();
    await expect(ensureSqliteDirectoryExcluded()).resolves.toBeUndefined();
    expect(backupModule.excludeFromBackup).toHaveBeenCalledTimes(3);
    expect(backupModule.isExcludedFromBackup(DB_DIR)).toBe(true);
  });

  it('fails closed when the flag cannot be read back, so the database is not opened', async () => {
    mockNative.applies = false;
    await expect(ensureSqliteDirectoryExcluded()).rejects.toThrow('backup exclusion not applied');
  });

  it('fails when the module throws, and when expo-sqlite reports no directory', async () => {
    (backupModule.excludeFromBackup as jest.Mock).mockImplementationOnce(() => {
      throw new Error('native failure');
    });
    await expect(ensureSqliteDirectoryExcluded()).rejects.toThrow();

    mockSqlite.directory = undefined;
    await expect(ensureSqliteDirectoryExcluded()).rejects.toThrow('no database directory');
    expect(backupModule.excludeFromBackup).toHaveBeenCalledTimes(1);
  });

  it('is a no-op that resolves on Android and never touches the module', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    try {
      await expect(ensureSqliteDirectoryExcluded()).resolves.toBeUndefined();
    } finally {
      jest.restoreAllMocks();
    }
    expect(backupModule.excludeFromBackup).not.toHaveBeenCalled();
    expect(backupModule.isExcludedFromBackup).not.toHaveBeenCalled();
  });
});
