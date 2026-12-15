// Android backup exclusion (app-runtime design 9, owner decision D2). The database holds the couple
// key, so no copy of it may leave the phone through Auto Backup or a device-to-device transfer.
//
// The plugin sets `android:allowBackup="false"` and points `android:dataExtractionRules` (API 31+)
// and `android:fullBackupContent` (API 30 and below) at two generated files under `res/xml`. Both
// exclude the app database directory (expo-sqlite keeps it in `files/SQLite`, which holds the
// `*.db`, `*.db-wal` and `*.db-shm` files), any classic `databases/` entry, and the secure-store
// preferences (`SecureStore.xml`). Android rules take literal paths and directories, not globs, so
// the directory entry is what covers the three file kinds.
//
// It applies to every variant: there is no gate. Running it twice gives the same manifest and the
// same files. It replaces rule attributes another plugin attached (expo-secure-store attaches its
// own when its plugin is listed); the lists below already cover the secure-store preferences.
//
// Plain CommonJS on purpose: Expo loads config plugins in Node.
const fs = require('node:fs');
const path = require('node:path');

const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const EXTRACTION_RULES_NAME = 'buridan_data_extraction_rules';
const BACKUP_RULES_NAME = 'buridan_backup_rules';

const EXCLUDES = [
  '<exclude domain="database" path="." />',
  '<exclude domain="file" path="SQLite" />',
  '<exclude domain="sharedpref" path="SecureStore.xml" />',
];

function excludeLines(indent) {
  return EXCLUDES.map((line) => `${indent}${line}`).join('\n');
}

const HEADER = '<?xml version="1.0" encoding="utf-8"?>\n';

const DATA_EXTRACTION_RULES_XML = `${HEADER}<data-extraction-rules>
  <cloud-backup>
${excludeLines('    ')}
  </cloud-backup>
  <device-transfer>
${excludeLines('    ')}
  </device-transfer>
</data-extraction-rules>
`;

const BACKUP_RULES_XML = `${HEADER}<full-backup-content>
${excludeLines('  ')}
</full-backup-content>
`;

/** @type {(config: import('expo/config').ExpoConfig) => import('expo/config').ExpoConfig} */
function withNoBackup(config) {
  config = withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    app.$['android:allowBackup'] = 'false';
    app.$['android:dataExtractionRules'] = `@xml/${EXTRACTION_RULES_NAME}`;
    app.$['android:fullBackupContent'] = `@xml/${BACKUP_RULES_NAME}`;
    return cfg;
  });

  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${EXTRACTION_RULES_NAME}.xml`), DATA_EXTRACTION_RULES_XML);
      fs.writeFileSync(path.join(dir, `${BACKUP_RULES_NAME}.xml`), BACKUP_RULES_XML);
      return cfg;
    },
  ]);
}

module.exports = withNoBackup;
