// The Android navigation bar buttons. With contrast enforcement off (so the strip behind them is the
// window background) nothing sets the light or dark button colour, and the theme attribute alone left
// the buttons white in light mode on the owner's phone. The plugin patches MainActivity so the button
// colour is set from the system theme at startup, on resume, on focus and on a theme change.

declare const __dirname: string;

import withNavBarAppearance from '../../plugins/with-nav-bar-appearance';
import { fs, makeProject, path, runPlugins } from './plugin-fixture';

// The MainActivity that Expo SDK 58 generates (React Native 0.88 template).
const MAIN_ACTIVITY = `package com.doyledit.buridan

import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Set the theme to AppTheme BEFORE onCreate to support
    // coloring the background, status bar, and navigation bar.
    // This is required for expo-splash-screen.
    setTheme(R.style.AppTheme);
    super.onCreate(null)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  /**
    * Align the back button behavior with Android S
    * where moving root activities to background instead of finishing activities.
    * @see <a href="https://developer.android.com/reference/android/app/Activity#onBackPressed()">onBackPressed</a>
    */
  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              // For non-root activities, use the default implementation to finish them.
              super.invokeDefaultOnBackPressed()
          }
          return
      }

      // Use the default back button implementation on Android S
      // because it's doing more than [Activity.moveTaskToBack] in fact.
      super.invokeDefaultOnBackPressed()
  }
}
`;

function setup(source: string = MAIN_ACTIVITY) {
  const project = makeProject();
  const dir = path.join(project.root, 'android/app/src/main/java/com/doyledit/buridan');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'MainActivity.kt');
  fs.writeFileSync(file, source);
  return { project, file };
}

describe('the navigation bar appearance plugin', () => {
  it('sets the button colour from the system theme at the points the colour can be lost', async () => {
    const { project, file } = setup();
    await runPlugins(project, (config) => withNavBarAppearance(config));
    const out = fs.readFileSync(file, 'utf8');
    expect(out).toContain('import android.content.res.Configuration');
    expect(out).toContain('import androidx.core.view.WindowCompat');
    expect(out).toMatch(/super\.onCreate\(null\)\n\s+applyNavigationBarAppearance\(\)/);
    expect(out).toMatch(
      /override fun onResume\(\) \{\s+super\.onResume\(\)\s+applyNavigationBarAppearance\(\)/,
    );
    expect(out).toMatch(
      /override fun onConfigurationChanged\(newConfig: Configuration\) \{\s+super\.onConfigurationChanged\(newConfig\)\s+applyNavigationBarAppearance\(\)/,
    );
    expect(out).toMatch(
      /override fun onWindowFocusChanged\(hasFocus: Boolean\) \{\s+super\.onWindowFocusChanged\(hasFocus\)\s+if \(hasFocus\) applyNavigationBarAppearance\(\)/,
    );
    // Light buttons only on the dark theme.
    expect(out).toContain('Configuration.UI_MODE_NIGHT_YES');
    expect(out).toContain('isAppearanceLightNavigationBars = !night');
    // The rest of the template is untouched.
    expect(out).toContain('override fun getMainComponentName(): String = "main"');
    expect(out.trimEnd().endsWith('}')).toBe(true);
  });

  it('is idempotent', async () => {
    const { project, file } = setup();
    await runPlugins(project, (config) => withNavBarAppearance(config));
    const first = fs.readFileSync(file, 'utf8');
    await runPlugins(project, (config) => withNavBarAppearance(config));
    expect(fs.readFileSync(file, 'utf8')).toBe(first);
  });

  it('fails the prebuild when the template no longer has the line it hooks, instead of doing nothing', async () => {
    const { project } = setup(
      MAIN_ACTIVITY.replace('super.onCreate(null)', 'super.onCreate(savedInstanceState)'),
    );
    await expect(runPlugins(project, (config) => withNavBarAppearance(config))).rejects.toThrow(
      /with-nav-bar-appearance/,
    );
  });

  it('is listed in app.json', () => {
    const json = JSON.parse(fs.readFileSync(path.join(__dirname, '../../app.json'), 'utf8')) as {
      expo: { plugins: unknown[] };
    };
    expect(json.expo.plugins).toContain('./plugins/with-nav-bar-appearance.js');
  });
});
