// The Android window background (the colour behind the system navigation bar and anywhere no view
// draws). Under edge-to-edge the navigation bar is transparent, so without this the strip below the
// native tab bar shows a Material default (purple on the owner's phone in dark mode). The plugin sets
// `android:windowBackground` to the theme's `surface` (the tab bar colour) for light and dark.

declare const __dirname: string;

import withWindowBackground from '../../plugins/with-window-background';
import { colors } from '../../src/theme/colors.generated';
import { fs, makeProject, path, runPlugins } from './plugin-fixture';

const STYLES = `<resources xmlns:tools="http://schemas.android.com/tools">
  <style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">
    <item name="android:statusBarColor">@android:color/transparent</item>
    <item name="android:navigationBarColor">@android:color/transparent</item>
  </style>
</resources>
`;
const COLORS = '<resources>\n  <color name="colorPrimary">#023c69</color>\n</resources>\n';

function setup() {
  const project = makeProject();
  const values = path.join(project.root, 'android/app/src/main/res/values');
  const night = path.join(project.root, 'android/app/src/main/res/values-night');
  fs.mkdirSync(values, { recursive: true });
  fs.mkdirSync(night, { recursive: true });
  fs.writeFileSync(path.join(values, 'styles.xml'), STYLES);
  fs.writeFileSync(path.join(values, 'colors.xml'), COLORS);
  return { project, values, night };
}

describe('the window background plugin', () => {
  it('points the app theme at a colour that is the surface token, light and dark', async () => {
    const { project, values, night } = setup();
    await runPlugins(project, (config) => withWindowBackground(config));
    const styles = fs.readFileSync(path.join(values, 'styles.xml'), 'utf8');
    expect(styles).toMatch(
      /<item name="android:windowBackground">@color\/buridan_window_background<\/item>/,
    );
    const light = fs.readFileSync(path.join(values, 'colors.xml'), 'utf8');
    const dark = fs.readFileSync(path.join(night, 'colors.xml'), 'utf8');
    expect(light).toContain(
      `<color name="buridan_window_background">${colors.light.surface}</color>`,
    );
    expect(dark).toContain(
      `<color name="buridan_window_background">${colors.dark.surface}</color>`,
    );
    // Existing entries stay.
    expect(light).toContain('<color name="colorPrimary">#023c69</color>');
    expect(styles).toContain('android:navigationBarColor');
  });

  it('sets light or dark system bar icons per theme and leaves navigation bar contrast to React Native', async () => {
    const { project, values, night } = setup();
    await runPlugins(project, (config) => withWindowBackground(config));
    const styles = fs.readFileSync(path.join(values, 'styles.xml'), 'utf8');
    // Dark icons on the light theme (a light bar), light icons on the dark theme: the bool differs.
    expect(styles).toContain(
      '<item name="android:windowLightStatusBar">@bool/buridan_light_system_bars</item>',
    );
    expect(styles).toContain(
      '<item name="android:windowLightNavigationBar">@bool/buridan_light_system_bars</item>',
    );
    // With contrast left at its default (enforced), React Native's own startup code sets the navigation
    // bar button colour from the system theme. Turning it off made the buttons stay white in light mode.
    expect(styles).not.toContain('enforceNavigationBarContrast');
    expect(fs.readFileSync(path.join(values, 'buridan_system_bars.xml'), 'utf8')).toContain(
      '<bool name="buridan_light_system_bars">true</bool>',
    );
    expect(fs.readFileSync(path.join(night, 'buridan_system_bars.xml'), 'utf8')).toContain(
      '<bool name="buridan_light_system_bars">false</bool>',
    );
  });

  it('is idempotent', async () => {
    const { project, values, night } = setup();
    await runPlugins(project, (config) => withWindowBackground(config));
    const first = [
      fs.readFileSync(path.join(values, 'styles.xml'), 'utf8'),
      fs.readFileSync(path.join(values, 'colors.xml'), 'utf8'),
      fs.readFileSync(path.join(night, 'colors.xml'), 'utf8'),
      fs.readFileSync(path.join(night, 'buridan_system_bars.xml'), 'utf8'),
    ];
    await runPlugins(project, (config) => withWindowBackground(withWindowBackground(config)));
    expect([
      fs.readFileSync(path.join(values, 'styles.xml'), 'utf8'),
      fs.readFileSync(path.join(values, 'colors.xml'), 'utf8'),
      fs.readFileSync(path.join(night, 'colors.xml'), 'utf8'),
      fs.readFileSync(path.join(night, 'buridan_system_bars.xml'), 'utf8'),
    ]).toEqual(first);
    expect(first[0]?.match(/android:windowBackground/g)).toHaveLength(1);
  });
});

describe('the app config', () => {
  it('lists the plugin', () => {
    const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../../app.json'), 'utf8')) as {
      expo: { plugins: unknown[] };
    };
    expect(app.expo.plugins).toContain('./plugins/with-window-background.js');
  });
});
