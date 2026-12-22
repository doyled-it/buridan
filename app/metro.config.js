// Metro configuration for a pnpm workspace.
//
// Expo SDK 52 and later configure Metro for monorepos automatically:
// `expo/metro-config` adds the workspace root to `watchFolders` and sets the
// `nodeModulesPaths` for hoisted and per-package node_modules. pnpm's
// symlinked (isolated) layout is handled by Metro's symlink support, which is
// on by default in current Metro. So no `node-linker=hoisted` and no manual
// watchFolders are needed.
//
// The one addition is the gate of the runtime check route (app-runtime plan task 16). The route
// file `src/app/runtime-check.tsx` is a debug screen for the on-device gates. Metro's `blockList`
// removes a matching file from the file map, so a build made WITHOUT `EXPO_PUBLIC_RUNTIME_CHECK=1`
// has no such file for Expo Router's `require.context` to find and nothing that can import it: the
// route is not registered and the screen is not in the bundle (not merely rendered empty). The
// flag is read when this file loads, so it must be set in the environment of the Metro process
// (the build script does). `test/metro-config.test.ts` pins both sides.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

/**
 * Matches `.../src/app/runtime-check.<ext>` and anything under a `.../src/app/runtime-check/`
 * folder. It is not anchored to the absolute path of this checkout, so a symlinked or moved
 * workspace cannot make the file slip past it.
 */
function runtimeCheckPattern() {
  return /[\\/]src[\\/]app[\\/]runtime-check([\\/].*|\.[A-Za-z0-9.]+)$/;
}

if (process.env.EXPO_PUBLIC_RUNTIME_CHECK !== '1') {
  const existing = config.resolver.blockList;
  const list = Array.isArray(existing) ? existing : existing ? [existing] : [];
  config.resolver.blockList = [...list, runtimeCheckPattern()];
}

module.exports = config;
