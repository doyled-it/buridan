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
// Running it twice gives the same files. Plain CommonJS on purpose: Expo loads config plugins in Node.
const fs = require('node:fs');
const path = require('node:path');

const {
  AndroidConfig,
  withAndroidColors,
  withAndroidColorsNight,
  withAndroidStyles,
} = require('expo/config-plugins');

const COLOR_NAME = 'buridan_window_background';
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
  return withAndroidStyles(config, (cfg) => {
    cfg.modResults = AndroidConfig.Styles.assignStylesValue(cfg.modResults, {
      add: true,
      parent: AndroidConfig.Styles.getAppThemeGroup(),
      name: 'android:windowBackground',
      value: `@color/${COLOR_NAME}`,
    });
    return cfg;
  });
}

module.exports = withWindowBackground;
