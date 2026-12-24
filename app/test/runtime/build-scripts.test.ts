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
  mkdtempSync(prefix: string): string;
  mkdirSync(p: string, o: { recursive: true }): void;
  writeFileSync(p: string, data: string, o?: { mode: number }): void;
}>('fs');
const tmpdir = jest.requireActual<{ tmpdir(): string }>('os').tmpdir();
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

  it('forwards the runtime check flag to the bundle stage only, when it is exactly 1', () => {
    const bundleTitle = script === 'android-build.sh' ? 'gradle' : 'xcodebuild';
    const on = dryRun(script, [], { PATH: '/usr/bin:/bin', EXPO_PUBLIC_RUNTIME_CHECK: '1' });
    expect(on.status).toBe(0);
    expect(stage(on.stdout, bundleTitle)).toContain('EXPO_PUBLIC_RUNTIME_CHECK=1');
    for (const title of ['prebuild', 'verify-backup', 'pod install', 'debug keystore']) {
      if (on.stdout.includes(`== ${title}`)) {
        expect(stage(on.stdout, title)).not.toContain('RUNTIME_CHECK');
      }
    }
    expect(on.stdout).not.toMatch(/BURIDAN_DEV_RELAY/);
    for (const value of [undefined, '', '0', 'true', '11', ' 1']) {
      const env: Record<string, string> = { PATH: '/usr/bin:/bin' };
      if (value !== undefined) env.EXPO_PUBLIC_RUNTIME_CHECK = value;
      const off = dryRun(script, [], env);
      expect(off.status).toBe(0);
      expect(off.stdout).not.toContain('RUNTIME_CHECK');
    }
  });

  it('shows both the runtime check flag and the dev relay variables with both set', () => {
    const result = dryRun(script, ['--dev-relay'], {
      PATH: '/usr/bin:/bin',
      EXPO_PUBLIC_RUNTIME_CHECK: '1',
      EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL: 'http://192.168.1.20:8787',
    });
    expect(result.status).toBe(0);
    const bundle = stage(result.stdout, script === 'android-build.sh' ? 'gradle' : 'xcodebuild');
    expect(bundle).toContain('EXPO_PUBLIC_BURIDAN_DEV_RELAY=1');
    expect(bundle).toContain('EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL=<from the environment>');
    expect(bundle).toContain('EXPO_PUBLIC_RUNTIME_CHECK=1');
    expect(stage(result.stdout, 'prebuild')).not.toContain('RUNTIME_CHECK');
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

// The functions in build-common.sh, run through `sh -c '. build-common.sh; ...'` with no dry-run bypass.
const COMMON = path.join(SCRIPTS, 'build-common.sh');

function shell(snippet: string, env: Record<string, string> = {}): Spawned {
  return childProcess.spawnSync('sh', ['-c', `. '${COMMON}'; ${snippet}`], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', ...env },
  });
}

function scratchDir(): string {
  return fs.mkdtempSync(path.join(tmpdir, 'buridan-build-fn-'));
}

describe('build-common.sh keeps globbing on in the calling script', () => {
  it('lets a glob in the sourcing script expand', () => {
    const dir = scratchDir();
    fs.writeFileSync(path.join(dir, 'a.txt'), '');
    fs.writeFileSync(path.join(dir, 'b.txt'), '');
    const result = shell(`cd '${dir}'; echo *.txt`);
    expect(result.stdout.trim()).toBe('a.txt b.txt');
  });

  it('turns globbing off only for the word list of a stage, and back on after it', () => {
    const dir = scratchDir();
    fs.writeFileSync(path.join(dir, 'A=axb'), '');
    fs.writeFileSync(path.join(dir, 'k.txt'), '');
    const result = shell(
      `cd '${dir}'; DRY_RUN=0; run_isolated demo '${dir}/log' "HOME=${dir} A=a*b" 'echo "A=$A"' && cat '${dir}/log'; echo *.txt`,
    );
    expect(result.status).toBe(0);
    // The star in the value reached the stage unexpanded (A=a*b would have matched the file A=axb).
    expect(result.stdout).toContain('A=a*b');
    expect(result.stdout).not.toContain('A=axb');
    expect(result.stdout.trim().split('\n').pop()).toBe('k.txt');
  });

  it('prints HOME first, outside the failure tail, when a stage fails', () => {
    const dir = scratchDir();
    const result = shell(
      `DRY_RUN=0; run_isolated demo '${dir}/log' "HOME=${dir}/h PATH=/usr/bin:/bin" 'seq 1 100; exit 3'`,
    );
    expect(result.status).toBe(1);
    expect(result.stdout.split('\n')[3]).toBe(`HOME=${dir}/h`);
    expect(result.stderr).toContain('demo failed');
  });
});

describe('ios_preflight', () => {
  function fakeSimctl(withRuntime: boolean): string {
    const dir = scratchDir();
    const file = path.join(dir, 'simctl');
    fs.writeFileSync(
      file,
      `#!/bin/sh\n${withRuntime ? 'echo "iOS 26.5 (26.5 - 23F77) - com.apple.CoreSimulator.SimRuntime.iOS-26-5"' : 'echo "== Runtimes =="'}\n`,
      { mode: 0o755 },
    );
    return file;
  }
  function cellar(withPod: boolean): string {
    const dir = scratchDir();
    if (withPod) fs.mkdirSync(path.join(dir, '1.16.2', 'libexec'), { recursive: true });
    return dir;
  }

  it('passes when the Cellar has a cocoapods libexec folder (needs globbing on)', () => {
    const result = shell('ios_preflight /nonexistent', {
      SIMCTL_CMD: fakeSimctl(true),
      COCOAPODS_CELLAR: cellar(true),
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('passes with no Cellar when pod is on the build PATH', () => {
    const bin = scratchDir();
    fs.writeFileSync(path.join(bin, 'pod'), '#!/bin/sh\n', { mode: 0o755 });
    const result = shell(`ios_preflight '${bin}:/usr/bin:/bin'`, {
      SIMCTL_CMD: fakeSimctl(true),
      COCOAPODS_CELLAR: cellar(false),
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('fails with a clear message when CocoaPods is nowhere', () => {
    const result = shell('ios_preflight /nonexistent', {
      SIMCTL_CMD: fakeSimctl(true),
      COCOAPODS_CELLAR: cellar(false),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('CocoaPods is not installed');
  });

  it('fails when no iOS simulator runtime is installed, and installs nothing', () => {
    const result = shell('ios_preflight /nonexistent', {
      SIMCTL_CMD: fakeSimctl(false),
      COCOAPODS_CELLAR: cellar(true),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no iOS simulator runtime');
  });
});

describe('check_built_manifest', () => {
  const GOOD = `      A: android:allowBackup(0x01010280)=(type 0x12)0x0
      A: android:fullBackupContent(0x010104eb)=@0x7f140000
      A: android:dataExtractionRules(0x0101063e)=@0x7f140001
`;
  const check = (manifest: string, dev = 0) =>
    shell('DEV_RELAY=$DEV; check_built_manifest "$MANIFEST"', {
      DEV: String(dev),
      MANIFEST: manifest,
    });

  it('accepts the manifest the real build produced', () => {
    expect(check(GOOD).status).toBe(0);
  });

  it('fails on allowBackup true, missing allowBackup, or missing rule attributes', () => {
    expect(check(GOOD.replace('0x12)0x0', '0x12)0xffffffff')).status).toBe(1);
    expect(check(GOOD.split('\n').slice(1).join('\n')).status).toBe(1);
    expect(check(GOOD.replace('android:dataExtractionRules(', 'android:other(')).status).toBe(1);
    expect(check(GOOD.replace('android:fullBackupContent(', 'android:other(')).status).toBe(1);
  });

  it('fails on usesCleartextTraffic unless the build is --dev-relay', () => {
    const cleartext = `${GOOD}      A: android:usesCleartextTraffic(0x010104ec)=(type 0x12)0xffffffff\n`;
    const release = check(cleartext);
    expect(release.status).toBe(1);
    expect(release.stderr).toContain('usesCleartextTraffic');
    expect(check(cleartext, 1).status).toBe(0);
  });

  it('fails when the datatransport backend service is in the built manifest', () => {
    const leaked = `${GOOD}      E: service (line=1)\n        A: android:name(0x01010003)="com.google.android.datatransport.runtime.backends.TransportBackendDiscovery"\n`;
    const result = check(leaked);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('TransportBackendDiscovery');
    expect(check(leaked, 1).status).toBe(1);
  });
});
