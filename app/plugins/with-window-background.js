// Android window background (design: the Android layout fixes on the ideas screens).
//
// Edge-to-edge makes the navigation bar transparent, so the strip behind it, under the native tab
// bar, shows the window background. Left alone that is a Material default, which is purple in dark
// mode on a Pixel. The plugin names a colour resource `buridan_window_background` (light in
// `values/colors.xml`, dark in `values-night/colors.xml`) and points the app theme's
// `android:windowBackground` at it. The value is the theme's `surface` token, which is the colour
// the tab bar uses (`src/shell/tab-bar-style.ts`), so bar and strip read as one. It is read from the
// generated theme file, so a token change reaches the build without editing this file.
//
// The same plugin sets the system bar icons to match. A light bar needs dark icons: the status bar
// icons and the navigation bar icons (`windowLightStatusBar`, `windowLightNavigationBar`) follow a
// bool resource that is true in `values` and false in `values-night`. `enforceNavigationBarContrast`
// is off so a 3-button navigation bar shows the window background: with it on, the system scrim is
// purple-tinted in dark mode on the owner's phone. React Native sets the navigation bar button colour
// only while contrast is enforced, and the theme attribute alone left the buttons white in light mode,
// so plugins/with-nav-bar-appearance.js sets the button colour from MainActivity.
//
// Running it twice gives the same files. Plain CommonJS on purpose: Expo loads config plugins in Node.
const fs = require('node:fs');
const path = require('node:path');

const {
  AndroidConfig,
  withAndroidColors,
  withAndroidColorsNight,
  withAndroidStyles,
  withDangerousMod,
} = require('expo/config-plugins');

const COLOR_NAME = 'buridan_window_background';
const BOOL_NAME = 'buridan_light_system_bars';
const BOOLS_FILE = 'buridan_system_bars.xml';
const TOKEN = 'surface';

function tokenOf(source, scheme) {
  const start = source.indexOf(`const ${scheme} = {`);
  const end = source.indexOf('} as const;', start);
  const block = start >= 0 && end > start ? source.slice(start, end) : '';
  const match = new RegExp(`\\n\\s+${TOKEN}: '(#[0-9a-fA-F]{6})'`).exec(block);
  if (!match) throw new Error(`with-window-background: no ${TOKEN} token in the ${scheme} theme`);
  return match[1];
}

function windowBackgrounds() {
  const file = path.join(__dirname, '../src/theme/colors.generated.ts');
  const source = fs.readFileSync(file, 'utf8');
  return { light: tokenOf(source, 'light'), dark: tokenOf(source, 'dark') };
}

/** @type {(config: import('expo/config').ExpoConfig) => import('expo/config').ExpoConfig} */
function withWindowBackground(config) {
  const value = windowBackgrounds();

  config = withAndroidColors(config, (cfg) => {
    cfg.modResults = AndroidConfig.Colors.assignColorValue(cfg.modResults, {
      name: COLOR_NAME,
      value: value.light,
    });
    return cfg;
  });
  config = withAndroidColorsNight(config, (cfg) => {
    cfg.modResults = AndroidConfig.Colors.assignColorValue(cfg.modResults, {
      name: COLOR_NAME,
      value: value.dark,
    });
    return cfg;
  });
  config = withAndroidStyles(config, (cfg) => {
    const parent = AndroidConfig.Styles.getAppThemeGroup();
    const items = [
      ['android:windowBackground', `@color/${COLOR_NAME}`],
      ['android:windowLightStatusBar', `@bool/${BOOL_NAME}`],
      ['android:windowLightNavigationBar', `@bool/${BOOL_NAME}`],
      ['android:enforceNavigationBarContrast', 'false'],
    ];
    for (const [name, itemValue] of items) {
      cfg.modResults = AndroidConfig.Styles.assignStylesValue(cfg.modResults, {
        add: true,
        parent,
        name,
        value: itemValue,
      });
    }
    return cfg;
  });

  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const res = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res');
      for (const [dir, light] of [
        ['values', true],
        ['values-night', false],
      ]) {
        fs.mkdirSync(path.join(res, dir), { recursive: true });
        fs.writeFileSync(
          path.join(res, dir, BOOLS_FILE),
          `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <bool name="${BOOL_NAME}">${light}</bool>\n</resources>\n`,
        );
      }
      return cfg;
    },
  ]);
}

module.exports = withWindowBackground;
