// The native tab bar draws Material symbols on Android through `expo-symbols`, which expo-router loads
// with a bare `require('expo-symbols')` from inside its own package. The iOS simulator never takes
// that path, and the screen tests replace `expo-router/native-tabs` with a fake, so a missing package
// first showed up as a crash on a real phone right after onboarding. These tests pin the three things
// that failure needs: the package is a declared dependency, expo-router can resolve it from where it
// runs, and every `md` icon name the app uses exists in its Material symbol table.

declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string; dirname(p: string): string }>(
  'path',
);
const fs = jest.requireActual<{
  readFileSync(p: string, e: 'utf8'): string;
  readdirSync(p: string, o: { recursive: true }): string[];
}>('fs');

const APP = path.join(__dirname, '..');
// The React Native typings declare `require` without `resolve`; Jest's runtime has it.
const resolve = (
  require as unknown as { resolve(id: string, options?: { paths: string[] }): string }
).resolve;

function mdIconNames(): string[] {
  const names = new Set<string>();
  const pattern = /\bmd=\{?\s*(["'`])([^"'`]+)\1\s*\}?/g;
  for (const rel of fs.readdirSync(path.join(APP, 'src'), { recursive: true })) {
    if (!/\.tsx?$/.test(rel)) continue;
    const text = fs.readFileSync(path.join(APP, 'src', rel), 'utf8');
    for (const m of text.matchAll(pattern)) names.add(m[2] ?? '');
  }
  return [...names];
}

describe('Android native tab icons', () => {
  it('uses at least one md icon, so the checks below are not vacuous', () => {
    expect(mdIconNames().length).toBeGreaterThan(0);
  });

  it('declares expo-symbols as a dependency of the app', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['expo-symbols']).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('lets expo-router resolve expo-symbols from its own location (pnpm links peers per package)', () => {
    const routerDir = path.dirname(resolve('expo-router/package.json'));
    const resolved = resolve('expo-symbols/package.json', { paths: [routerDir] });
    expect(resolved).toContain('expo-symbols');
  });

  it('only names icons that exist in the Material symbol table', () => {
    const table = JSON.parse(
      fs.readFileSync(
        path.join(
          path.dirname(resolve('expo-symbols/package.json')),
          'build',
          'android',
          'symbols.json',
        ),
        'utf8',
      ),
    ) as Record<string, number>;
    const missing = mdIconNames().filter((name) => !(name in table));
    expect(missing).toEqual([]);
  });
});
