// The local build scripts (task 13). Nothing here runs Gradle, Xcode or expo: the shell scripts are
// run with --dry-run, which prints each stage and runs none. The real build is the evidence in the
// task report.

declare const __dirname: string;

interface Spawned {
  status: number | null;
  stdout: string;
  stderr: string;
}
const childProcess = jest.requireActual<{
  spawnSync(
    command: string,
    args: string[],
    options: { encoding: 'utf8'; env: Record<string, string> },
  ): Spawned;
}>('child_process');
const fs = jest.requireActual<{
  readFileSync(p: string, enc: 'utf8'): string;
  existsSync(p: string): boolean;
}>('fs');
const path = jest.requireActual<{ join(...parts: string[]): string }>('path');
const nodeBinary = jest.requireActual<{ execPath: string }>('process').execPath;

const SCRIPTS = path.join(__dirname, '../../scripts');
const APP = path.join(__dirname, '../..');
const OUT = '/tmp/buridan-build-script-test';

// What a developer shell might already export. env -i inside the scripts must drop all of it.
const POLLUTED = {
  PATH: '/usr/bin:/bin',
  BURIDAN_DEV_RELAY: '1',
  EXPO_PUBLIC_BURIDAN_DEV_RELAY: '1',
  EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL: 'http://ambient.example:1',
};

function dryRun(script: string, args: string[], env: Record<string, string>): Spawned {
  return childProcess.spawnSync('sh', [path.join(SCRIPTS, script), '--dry-run', ...args, OUT], {
    encoding: 'utf8',
    env,
  });
}

function stage(output: string, title: string): string {
  const start = output.indexOf(`== ${title}`);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = output.indexOf('\n== ', start + 1);
  return output.slice(start, next === -1 ? undefined : next);
}

describe.each(['android-build.sh', 'ios-sim-run.sh'])('%s', (script) => {
  it('sets no dev relay variable at all without --dev-relay, whatever the caller exports', () => {
    const result = dryRun(script, [], POLLUTED);
    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/BURIDAN_DEV_RELAY/);
    expect(result.stdout).not.toContain('ambient.example');
    expect(result.stdout).not.toContain('NSAllowsLocalNetworking');
    expect(result.stdout).toContain('verify-backup --');
    expect(result.stdout).not.toContain('verify-backup --dev');
  });

  it('passes the dev variables only to the stage that needs them with --dev-relay', () => {
    const result = dryRun(script, ['--dev-relay'], {
      PATH: '/usr/bin:/bin',
      EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL: 'http://192.168.1.20:8787',
    });
    expect(result.status).toBe(0);
    const prebuild = stage(result.stdout, 'prebuild');
    expect(prebuild).toContain('BURIDAN_DEV_RELAY=1');
    expect(prebuild).not.toContain('EXPO_PUBLIC_');
    const bundle = stage(result.stdout, script === 'android-build.sh' ? 'gradle' : 'xcodebuild');
    expect(bundle).toContain('EXPO_PUBLIC_BURIDAN_DEV_RELAY=1');
    expect(bundle).toContain('EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL=<from the environment>');
    expect(bundle).not.toMatch(/(^|\s)BURIDAN_DEV_RELAY=1/);
    expect(result.stdout).toContain('verify-backup --dev');
    expect(result.stdout).not.toContain('192.168.1.20');
  });

  it('refuses --dev-relay without the relay address, and unknown flags', () => {
    const noUrl = dryRun(script, ['--dev-relay'], { PATH: '/usr/bin:/bin' });
    expect(noUrl.status).toBe(1);
    expect(noUrl.stderr).toContain('EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL');
    expect(dryRun(script, ['--bogus'], { PATH: '/usr/bin:/bin' }).status).toBe(1);
  });

  it('runs every stage under env -i with a scratch HOME inside the output folder', () => {
    const result = dryRun(script, [], { PATH: '/usr/bin:/bin' });
    const envLines = result.stdout.split('\n').filter((line) => line.includes('env -i'));
    expect(envLines.length).toBeGreaterThanOrEqual(2);
    for (const line of envLines) expect(line).toContain(`env -i HOME=${OUT}/home`);
  });

  it('prebuilds only into the output folder', () => {
    const result = dryRun(script, [], { PATH: '/usr/bin:/bin' });
    expect(result.stdout).toContain(`prebuild-scratch.mjs '${OUT}'`);
    for (const line of result.stdout.split('\n')) {
      for (const match of line.matchAll(/([^\s']*)\/(android|ios)\b(?!\.)/g)) {
        expect(match[1]).toBe(`${OUT}/ws/app`);
      }
    }
  });

  it('never names a native folder of the app as a write target', () => {
    const source = fs.readFileSync(path.join(SCRIPTS, script), 'utf8');
    const common = fs.readFileSync(path.join(SCRIPTS, 'build-common.sh'), 'utf8');
    const code = [source, common]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'));
    for (const line of code) {
      for (const match of line.matchAll(/\$\{?(\w+)\}?\/(android|ios)\b/g)) {
        // WS_APP is the scratch copy. APP_DIR/android appears only in the guard that refuses it.
        const allowed = match[1] === 'WS_APP' || /die|"\$APP_DIR\/(android|ios)/.test(line);
        expect({ line, allowed }).toEqual({ line, allowed: true });
      }
    }
  });
});

describe('android-build.sh', () => {
  it('builds arm64 only, release, with R8 and resource shrinking, and no SDK download', () => {
    const result = dryRun('android-build.sh', [], { PATH: '/usr/bin:/bin' });
    const gradle = stage(result.stdout, 'gradle');
    expect(gradle).toContain('assembleRelease');
    expect(gradle).toContain('-PreactNativeArchitectures=arm64-v8a');
    expect(gradle).toContain('-Pandroid.builder.sdkDownload=false');
    expect(gradle).toContain('-Pandroid.enableMinifyInReleaseBuilds=true');
    expect(gradle).toContain('-Pandroid.enableShrinkResourcesInReleaseBuilds=true');
    expect(gradle).toContain('NODE_ENV=production');
  });

  it('prints no signing or push secret value, even when the environment has one', () => {
    const result = dryRun('android-build.sh', [], {
      PATH: '/usr/bin:/bin',
      GOOGLE_SERVICES_JSON: '/secret/place/google-services.json',
    });
    expect(result.stdout).not.toContain('/secret/place');
    expect(result.stdout).toContain('GOOGLE_SERVICES_JSON=<from the environment>');
  });
});

describe('prebuild-scratch.mjs', () => {
  it('refuses an output folder that is a native folder of the app, and creates nothing there', () => {
    for (const name of ['android', 'ios']) {
      const target = path.join(APP, name);
      const result = childProcess.spawnSync(
        nodeBinary,
        [path.join(SCRIPTS, 'prebuild-scratch.mjs'), target],
        { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } },
      );
      expect(result.status).toBe(2);
      expect(fs.existsSync(target)).toBe(false);
    }
  });

  it('refuses the app folder itself and a missing output argument', () => {
    const run = (args: string[]) =>
      childProcess.spawnSync(nodeBinary, [path.join(SCRIPTS, 'prebuild-scratch.mjs'), ...args], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin' },
      }).status;
    expect(run([APP])).toBe(2);
    expect(run([])).toBe(2);
  });
});
