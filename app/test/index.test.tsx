// The old placeholder route is gone, and the tabs index route is the Ideas tab: "/" is where the app
// lands after onboarding and on every launch, and Tonight (app/src/app/(tabs)/tonight.tsx) is a
// placeholder until decide-screens. test/screens/shell.test.tsx covers the shell.
const fs = jest.requireActual<{ existsSync(p: string): boolean }>('fs');
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
declare const __dirname: string;

const route = (...p: string[]): string => path.join(__dirname, '..', 'src', 'app', ...p);

describe('the route files', () => {
  it('the toolchain placeholder at src/app/index.tsx is gone', () => {
    expect(fs.existsSync(route('index.tsx'))).toBe(false);
  });

  it('Ideas is the tabs index route and Tonight is its own file', () => {
    const fsText = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');
    expect(fs.existsSync(route('(tabs)', 'ideas.tsx'))).toBe(false);
    expect(fs.existsSync(route('(tabs)', 'tonight.tsx'))).toBe(true);
    expect(fsText.readFileSync(route('(tabs)', '(ideas)', 'index.tsx'), 'utf8')).toContain(
      'IdeasView',
    );
    expect(fsText.readFileSync(route('(tabs)', 'tonight.tsx'), 'utf8')).toContain(
      'PlaceholderScreen',
    );
  });

  it('the runtime check route is still a route file', () => {
    expect(fs.existsSync(route('runtime-check.tsx'))).toBe(true);
  });
});
