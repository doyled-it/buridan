// The old placeholder route is gone: Tonight (app/src/app/(tabs)/index.tsx) replaced it, and
// test/screens/shell.test.tsx covers the shell. This file pins that the replacement happened.
const fs = jest.requireActual<{ existsSync(p: string): boolean }>('fs');
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
declare const __dirname: string;

const route = (...p: string[]): string => path.join(__dirname, '..', 'src', 'app', ...p);

describe('the route files', () => {
  it('the toolchain placeholder at src/app/index.tsx is gone', () => {
    expect(fs.existsSync(route('index.tsx'))).toBe(false);
  });

  it('Tonight is the tabs index route', () => {
    expect(fs.existsSync(route('(tabs)', 'index.tsx'))).toBe(true);
  });

  it('the runtime check route is still a route file', () => {
    expect(fs.existsSync(route('runtime-check.tsx'))).toBe(true);
  });
});
