// Pins the app icon fields in app.json and that every referenced file exists. The PNGs themselves are
// generated (app/scripts/gen-app-icon.mjs) and kept fresh by `--check` inside `lint`.
declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
const fs = jest.requireActual<{
  existsSync(p: string): boolean;
  readFileSync(p: string, e: 'utf8'): string;
}>('fs');

const APP = path.join(__dirname, '..');
const expo = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8')).expo;

describe('app icon config', () => {
  it('points every icon field at the generated PNGs', () => {
    expect(expo.icon).toBe('./assets/icon/icon.png');
    expect(expo.ios.icon).toEqual({
      light: './assets/icon/icon.png',
      dark: './assets/icon/icon-dark.png',
      tinted: './assets/icon/icon-tinted.png',
    });
    expect(expo.android.adaptiveIcon).toEqual({
      foregroundImage: './assets/icon/android-foreground.png',
      backgroundColor: '#f8cc43',
      monochromeImage: './assets/icon/android-monochrome.png',
    });
  });

  it('references only files that exist', () => {
    const refs = [
      expo.icon,
      ...Object.values(expo.ios.icon),
      expo.android.adaptiveIcon.foregroundImage,
      expo.android.adaptiveIcon.monochromeImage,
    ] as string[];
    for (const ref of refs) expect(fs.existsSync(path.join(APP, ref))).toBe(true);
  });

  it('keeps the Android background in step with the source SVG', () => {
    const svg = fs.readFileSync(
      path.join(APP, '..', 'docs', 'design', 'icon', 'svg', 'b-android-background-yellow.svg'),
      'utf8',
    );
    expect(svg).toContain(`fill:${expo.android.adaptiveIcon.backgroundColor}`);
  });
});
