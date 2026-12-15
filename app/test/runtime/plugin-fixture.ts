// Shared fixtures for the config plugin tests: a throwaway prebuild-shaped project (an Android
// manifest and an iOS Info.plist) and a runner that applies plugins to it with Expo's own mod
// compiler, so the plugins are exercised the way `expo prebuild` runs them. No native build runs.

import type { ExpoConfig } from 'expo/config';
import { compileModsAsync } from 'expo/config-plugins';

// The app package has no Node typings, so Node modules come in through requireActual (the same
// way platform-source-rules.test.ts reads the file system).
export interface NodeFs {
  mkdtempSync(prefix: string): string;
  mkdirSync(p: string, o: { recursive: true }): void;
  writeFileSync(p: string, data: string): void;
  readFileSync(p: string, enc: 'utf8'): string;
  readdirSync(p: string): string[];
  rmSync(p: string): void;
}
export interface NodePath {
  join(...parts: string[]): string;
  dirname(p: string): string;
}
export const fs = jest.requireActual<NodeFs>('fs');
export const path = jest.requireActual<NodePath>('path');
const os = jest.requireActual<{ tmpdir(): string }>('os');
/** The Node binary running Jest, for spawning the verify script. */
export const nodeBinary = jest.requireActual<{ execPath: string }>('process').execPath;
export const childProcess = jest.requireActual<{
  spawnSync(
    command: string,
    args: string[],
    options: { encoding: 'utf8' },
  ): { status: number | null; stdout: string; stderr: string };
}>('child_process');

export const MANIFEST_FIXTURE = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:name=".MainApplication" android:label="@string/app_name" android:icon="@mipmap/ic_launcher" android:allowBackup="true" android:theme="@style/AppTheme" android:supportsRtl="true">
    <activity android:name=".MainActivity" android:exported="true"/>
  </application>
</manifest>
`;

export const PLIST_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Buridan</string>
</dict>
</plist>
`;

export const SECURE_STORE_RULES_FIXTURE = '<full-backup-content/>\n';

export interface Project {
  root: string;
  manifestPath: string;
  plistPath: string;
  xmlDir: string;
}

/** A fresh project directory under the OS temp dir (removed by the OS; tests never read it again). */
export function makeProject(): Project {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buridan-plugin-'));
  const manifestPath = path.join(root, 'android/app/src/main/AndroidManifest.xml');
  const plistPath = path.join(root, 'ios/Buridan/Info.plist');
  const xmlDir = path.join(root, 'android/app/src/main/res/xml');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.mkdirSync(xmlDir, { recursive: true });
  fs.writeFileSync(manifestPath, MANIFEST_FIXTURE);
  fs.writeFileSync(plistPath, PLIST_FIXTURE);
  fs.writeFileSync(path.join(xmlDir, 'secure_store_backup_rules.xml'), SECURE_STORE_RULES_FIXTURE);
  return { root, manifestPath, plistPath, xmlDir };
}

const BASE_CONFIG: ExpoConfig = { name: 'Buridan', slug: 'buridan' };

/** Applies `apply` to a config and runs every mod it registered against the project on disk. */
export async function runPlugins(
  project: Project,
  apply: (config: ExpoConfig) => ExpoConfig,
): Promise<void> {
  const config = apply({ ...BASE_CONFIG });
  await compileModsAsync(config, {
    projectRoot: project.root,
    platforms: ['android', 'ios'],
    assertMissingModProviders: false,
  });
}

export function read(file: string): string {
  return fs.readFileSync(file, 'utf8');
}
