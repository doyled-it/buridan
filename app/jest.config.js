const preset = require('jest-expo/jest-preset');

// jest-expo's default pattern keeps node_modules untransformed except for a
// short allow-list (it already admits `.pnpm` and the React Native packages).
// @buridan/core's sync code imports the @noble packages, which ship pure ESM,
// so they must go through babel-jest too. Under pnpm the path is
// node_modules/.pnpm/@noble+<name>@<version>/node_modules/@noble/<name>/, so
// the allow-list needs the `@noble` segment as well as `.pnpm`. The `qr` package (pairing code
// drawing) is pure ESM too; Metro transforms it for the app, so jest must as well. `qr(?=/)` keeps
// the entry from matching other packages whose names start with "qr".
const NOBLE = '@noble|qr(?=/)';
const [defaultPattern, ...rest] = preset.transformIgnorePatterns;
const widened = defaultPattern.replace('(?!(.pnpm|', `(?!(.pnpm|${NOBLE}|`);
if (widened === defaultPattern) {
  throw new Error('jest-expo transformIgnorePatterns changed shape; update app/jest.config.js');
}

/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/test/**/*.test.{ts,tsx}'],
  transformIgnorePatterns: [widened, ...rest],
  // The iOS header is native; screen tests see it as plain buttons (see test/support/mock-native-header).
  setupFilesAfterEnv: ['<rootDir>/test/support/mock-native-header.tsx'],
  // The build scripts leave scratch copies of the workspace under .scratch; their package.json files
  // would collide with the real ones in the Haste map.
  modulePathIgnorePatterns: ['<rootDir>/.scratch/'],
};
