// expo-camera's Android view enables an `OrientationEventListener` (the accelerometer) every time a
// camera view is built, and only disables it when the view is cleaned up. On GrapheneOS that shows a
// Sensors permission notice the moment the QR scan screen opens. The app never takes a photo or a
// video, so it does not need the value. `patches/expo-camera@58.0.15.patch` removes the listener.
// These tests pin the patch: it is registered, it is keyed to the installed version, and the Kotlin
// that gets built has no sensor listener anywhere. An expo-camera upgrade must re-check all of it
// (see AGENTS.md); the version test below fails first so the upgrade cannot slip past.

declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string; dirname(p: string): string }>(
  'path',
);
const fs = jest.requireActual<{
  readFileSync(p: string, e: 'utf8'): string;
  existsSync(p: string): boolean;
  readdirSync(p: string, o: { recursive: true }): string[];
}>('fs');

const APP = path.join(__dirname, '..');
const ROOT = path.join(APP, '..');
const resolve = (
  require as unknown as { resolve(id: string, options?: { paths: string[] }): string }
).resolve;

const PATCHED_VERSION = '58.0.15';
const CAMERA_DIR = path.dirname(resolve('expo-camera/package.json', { paths: [APP] }));
const KOTLIN_ROOT = path.join(CAMERA_DIR, 'android', 'src');

function kotlinFiles(): string[] {
  return fs
    .readdirSync(KOTLIN_ROOT, { recursive: true })
    .filter((rel) => rel.endsWith('.kt'))
    .map((rel) => path.join(KOTLIN_ROOT, rel));
}

describe('expo-camera has no Android sensor listener', () => {
  it('reads real Kotlin sources, so the checks below are not vacuous', () => {
    const files = kotlinFiles();
    expect(files.length).toBeGreaterThan(5);
    expect(files.some((f) => f.endsWith('ExpoCameraView.kt'))).toBe(true);
  });

  it('has no OrientationEventListener or SensorManager in any Kotlin file', () => {
    const offenders = kotlinFiles()
      .filter((file) =>
        /OrientationEventListener|SensorManager|SensorEventListener/.test(
          fs.readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => path.join('expo-camera', file.slice(CAMERA_DIR.length + 1)));
    expect(offenders).toEqual([]);
  });

  it('has no orientationEventListener.enable() call in the camera view', () => {
    const view = fs.readFileSync(
      path.join(KOTLIN_ROOT, 'main', 'java', 'expo', 'modules', 'camera', 'ExpoCameraView.kt'),
      'utf8',
    );
    expect(view).not.toMatch(/orientationEventListener/);
  });

  it('pins the exact expo-camera version the patch is written for', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['expo-camera']).toBe(PATCHED_VERSION);
    const installed = JSON.parse(
      fs.readFileSync(path.join(CAMERA_DIR, 'package.json'), 'utf8'),
    ) as {
      version: string;
    };
    expect(installed.version).toBe(PATCHED_VERSION);
  });

  it('registers the patch with pnpm and ships the patch file', () => {
    const workspace = fs.readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8');
    expect(workspace).toMatch(
      new RegExp(
        `patchedDependencies:\\s*\\n\\s+expo-camera@${PATCHED_VERSION.replace(/\./g, '\\.')}:\\s*patches/expo-camera@${PATCHED_VERSION.replace(/\./g, '\\.')}\\.patch`,
      ),
    );
    const patchPath = path.join(ROOT, 'patches', `expo-camera@${PATCHED_VERSION}.patch`);
    expect(fs.existsSync(patchPath)).toBe(true);
    const patch = fs.readFileSync(patchPath, 'utf8');
    expect(patch).toContain('ExpoCameraView.kt');
    expect(patch).toMatch(/^-\s*orientationEventListener\.enable\(\)/m);
  });
});
