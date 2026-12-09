// Metro configuration for a pnpm workspace.
//
// Expo SDK 52 and later configure Metro for monorepos automatically:
// `expo/metro-config` adds the workspace root to `watchFolders` and sets the
// `nodeModulesPaths` for hoisted and per-package node_modules. pnpm's
// symlinked (isolated) layout is handled by Metro's symlink support, which is
// on by default in current Metro. So no `node-linker=hoisted` and no manual
// watchFolders are needed, and this file only exposes the default config so
// that any later change has one obvious place to live.
const { getDefaultConfig } = require('expo/metro-config');

module.exports = getDefaultConfig(__dirname);
