// The runtime check route must not exist in a build made without EXPO_PUBLIC_RUNTIME_CHECK=1: not
// in Expo Router's route tree and not in the bundle. The mechanism is Metro's `resolver.blockList`
// in metro.config.js, evaluated when the config loads. These tests load the config both ways.
// (Task 16b greps the real release bundle; this pins the rule that makes the grep come out empty.)

type MetroConfig = { resolver: { blockList: RegExp | RegExp[] } };
declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string; sep: string }>('path');
const fs = jest.requireActual<{
  existsSync(p: string): boolean;
  readFileSync(p: string, e: 'utf8'): string;
}>('fs');

const APP = path.join(__dirname, '..');
const ROUTE_FILES = [
  path.join(APP, 'src', 'app', 'runtime-check.tsx'),
  path.join(APP, 'src', 'app', 'runtime-check.ios.tsx'),
  path.join(APP, 'src', 'app', 'runtime-check', 'index.tsx'),
];
const OTHER_FILES = [
  path.join(APP, 'src', 'app', 'index.tsx'),
  path.join(APP, 'src', 'app', '_layout.tsx'),
  path.join(APP, 'src', 'app', 'runtime-checks.tsx'),
  path.join(APP, 'src', 'runtime', 'app-session.ts'),
  path.join(APP, 'test', 'runtime-check.test.tsx'),
];

function loadConfig(flag: string | undefined): MetroConfig {
  const saved = process.env.EXPO_PUBLIC_RUNTIME_CHECK;
  if (flag === undefined) delete process.env.EXPO_PUBLIC_RUNTIME_CHECK;
  else process.env.EXPO_PUBLIC_RUNTIME_CHECK = flag;
  try {
    let loaded: MetroConfig | undefined;
    jest.isolateModules(() => {
      loaded = jest.requireActual<MetroConfig>('../metro.config.js');
    });
    if (loaded === undefined) throw new Error('config did not load');
    return loaded;
  } finally {
    if (saved === undefined) delete process.env.EXPO_PUBLIC_RUNTIME_CHECK;
    else process.env.EXPO_PUBLIC_RUNTIME_CHECK = saved;
  }
}

function blocked(config: MetroConfig, file: string): boolean {
  const list = Array.isArray(config.resolver.blockList)
    ? config.resolver.blockList
    : [config.resolver.blockList];
  return list.some((re) => re.test(file));
}

describe('the runtime check route gate', () => {
  it('the route file exists, so the test below is about something', () => {
    expect(fs.existsSync(path.join(APP, 'src', 'app', 'runtime-check.tsx'))).toBe(true);
  });

  it.each([undefined, '', '0', 'true', 'yes'])(
    'blocks the route file when the flag is %p',
    (flag) => {
      const config = loadConfig(flag);
      for (const file of ROUTE_FILES) expect(blocked(config, file)).toBe(true);
    },
  );

  it('blocks nothing else that the app ships', () => {
    const config = loadConfig(undefined);
    for (const file of OTHER_FILES) expect(blocked(config, file)).toBe(false);
  });

  it('does not block the route when the flag is exactly 1', () => {
    const config = loadConfig('1');
    for (const file of ROUTE_FILES) expect(blocked(config, file)).toBe(false);
  });

  it('keeps the default block list entries in both modes', () => {
    for (const flag of [undefined, '1']) {
      const config = loadConfig(flag);
      expect(blocked(config, path.join(APP, '.expo', 'types'))).toBe(true);
    }
  });

  it('nothing the app ships imports the runtime check or its self test', () => {
    // The screen is the only importer. A second importer would pull the blocked file in, or
    // carry the self test into a build without the flag.
    const src = path.join(APP, 'src');
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      const nodeFs = jest.requireActual<{
        readdirSync(
          p: string,
          o: { withFileTypes: true },
        ): Array<{ name: string; isDirectory(): boolean }>;
      }>('fs');
      for (const e of nodeFs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walk(p));
        else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
      }
      return out;
    };
    const importers = walk(src).filter((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return /from\s+'[^']*(runtime-check|self-test)'/.test(text);
    });
    expect(importers.map((f) => f.slice(APP.length + 1))).toEqual([
      path.join('src', 'app', 'runtime-check.tsx'),
    ]);
  });
});
