// Sets the Android navigation bar button colour from the system theme: light buttons in dark mode,
// dark buttons in light mode.
//
// The window background plugin turns navigation bar contrast enforcement off so the strip behind the
// buttons is the surface colour (the system scrim is purple-tinted in dark mode on the owner's phone).
// With enforcement off, React Native no longer sets the button colour, and the theme attribute alone
// left the buttons white in light mode. So MainActivity sets it itself: at startup, on resume, on
// window focus (the colour can be reset when the splash screen hands over) and when the system theme
// changes (the activity handles `uiMode` itself, so it is not recreated).
//
// The status bar icons are not touched here: React Native's StatusBar follows the app theme from JS.
//
// This patches the generated MainActivity.kt. It throws when the template no longer has the line it
// hooks, so a template change fails the prebuild and does not silently drop the fix. Running it twice
// gives the same file.

const { withMainActivity } = require('expo/config-plugins');

const MARKER = 'applyNavigationBarAppearance';
const IMPORTS = ['android.content.res.Configuration', 'androidx.core.view.WindowCompat'];
const ON_CREATE = '    super.onCreate(null)\n';

const METHODS = `
  // Buridan: the navigation bar buttons follow the system theme (plugins/with-nav-bar-appearance.js).
  override fun onResume() {
    super.onResume()
    ${MARKER}()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ${MARKER}()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) ${MARKER}()
  }

  private fun ${MARKER}() {
    val night =
      (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = !night
  }
`;

/** @param {string} source the generated MainActivity.kt */
function patch(source) {
  if (source.includes(`private fun ${MARKER}()`)) return source;
  if (!source.includes(ON_CREATE)) {
    throw new Error(
      'with-nav-bar-appearance: MainActivity.kt has no `super.onCreate(null)` line; update the plugin for the new template',
    );
  }
  const close = source.lastIndexOf('\n}');
  if (close < 0) throw new Error('with-nav-bar-appearance: MainActivity.kt has no closing brace');

  let out = source.replace(ON_CREATE, `${ON_CREATE}    ${MARKER}()\n`);
  const missing = IMPORTS.filter((name) => !out.includes(`import ${name}\n`));
  if (missing.length > 0) {
    const anchor = out.indexOf('import ');
    const lines = missing.map((name) => `import ${name}\n`).join('');
    out = out.slice(0, anchor) + lines + out.slice(anchor);
  }
  const end = out.lastIndexOf('\n}');
  return `${out.slice(0, end)}\n${METHODS.replace(/\n$/, '')}${out.slice(end)}`;
}

/** @type {(config: import('expo/config').ExpoConfig) => import('expo/config').ExpoConfig} */
function withNavBarAppearance(config) {
  return withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error('with-nav-bar-appearance: expected a Kotlin MainActivity');
    }
    cfg.modResults.contents = patch(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = withNavBarAppearance;
