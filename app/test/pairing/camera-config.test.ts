import { COPY } from '../../src/pairing/copy';

declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
const fs = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');

type PluginEntry = string | [string, Record<string, unknown>];
const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, '../../app.json'), 'utf8')) as {
  expo: { plugins: PluginEntry[]; ios?: unknown; android?: unknown };
};
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
};

function cameraEntry(): [string, Record<string, unknown>] {
  const entry = appJson.expo.plugins.find(
    (p): p is [string, Record<string, unknown>] => Array.isArray(p) && p[0] === 'expo-camera',
  );
  if (!entry) throw new Error('expo-camera plugin entry missing');
  return entry;
}

describe('camera config', () => {
  it('app.json carries the expo-camera plugin with recordAudioAndroid false', () => {
    const [, options] = cameraEntry();
    expect(options.recordAudioAndroid).toBe(false);
    expect(options.cameraPermission).toBe(COPY.extra.cameraUsage);
    // The plugin adds a default NSMicrophoneUsageDescription unless this is exactly false.
    expect(options.microphonePermission).toBe(false);
  });

  it('no microphone permission or description string in app.json', () => {
    const text = JSON.stringify(appJson);
    // Only the `microphonePermission: false` option may mention the microphone, and no string does.
    expect(text.replace('"microphonePermission":false', '')).not.toMatch(/microphone/i);
    expect(text).not.toMatch(/RECORD_AUDIO|MODIFY_AUDIO_SETTINGS|NSMicrophoneUsageDescription/);
    const [, options] = cameraEntry();
    expect(Object.keys(options).sort()).toEqual([
      'cameraPermission',
      'microphonePermission',
      'recordAudioAndroid',
    ]);
  });

  it('the camera usage text says what the camera is for and that no photos are kept', () => {
    const text = COPY.extra.cameraUsage;
    expect(text).toMatch(/camera/i);
    expect(text).toMatch(/code/i);
    expect(text).toMatch(/no photos|not .*photos|does not .*photos/i);
    expect(text).toMatch(/keep|kept|save/i);
    expect(text).not.toMatch(/[\u2014\u2013]/);
  });

  it('package.json pins expo-camera 58.0.15', () => {
    expect(pkg.dependencies['expo-camera']).toBe('58.0.15');
  });
});
