import js from '@eslint/js';
import { builtinModules } from 'node:module';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Single flat config for the whole repository. Packages add only overrides.
// core must stay pure TypeScript: no UI frameworks, and in core/src no DOM or Node.
const bannedPaths = ['react', 'react-dom', 'react-native', 'expo'].map((name) => ({
  name,
  message: 'core must stay free of React, React Native and Expo.',
}));
const bannedPatterns = [
  {
    group: [
      'react/*',
      'react-dom/*',
      'react-native/*',
      'react-native-*',
      'expo/*',
      'expo-*',
      '@expo/*',
      '@react-native/*',
      '@react-native-*/*',
    ],
    message: 'core must stay free of React, React Native and Expo.',
  },
];
const nodeImports = [
  ...builtinModules.filter((name) => !name.startsWith('_')),
  'node:*',
  ...builtinModules.map((name) => `${name}/*`),
];
const pureCoreRestrictedImports = ['error', { paths: bannedPaths, patterns: bannedPatterns }];
// esquery regexes cannot contain a slash, so [^a-z] stands for a separator (react-dom, react/jsx, expo-x).
// Matches the package names themselves, not lookalikes such as reactive-x or expose-x.
const dynamicImportRegex = '^(react|react-dom|react-native|expo)([^a-z]|$)|^@(expo|react-native)';

const dynamicImportRules = [
  {
    selector: `ImportExpression > Literal.source[value=/${dynamicImportRegex}/]`,
    message: 'core must stay free of React, React Native and Expo.',
  },
  {
    selector: `CallExpression[callee.name='require'] > Literal:first-child[value=/${dynamicImportRegex}/]`,
    message: 'core must stay free of React, React Native and Expo.',
  },
];
// Identifiers that name a seed, the couple key or a secret. esquery regexes cannot hold a slash.
const secretNameRegex = '/^(.*[sS]eed.*|ck|CK|.*[cC]oupleKey.*|.*[sS]ecret.*)$/';
const clockMessage = 'core/src takes the time and random numbers as arguments.';
const clockRules = [
  { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: clockMessage },
  { selector: "CallExpression[callee.name='Date']", message: clockMessage },
  { selector: "MemberExpression[property.name='randomUUID']", message: clockMessage },
  { selector: "MemberExpression[property.name='getRandomValues']", message: clockMessage },
  {
    selector: "MemberExpression[object.name='performance'][property.name='now']",
    message: clockMessage,
  },
  {
    selector: "MemberExpression[object.name='performance'][property.value='now']",
    message: clockMessage,
  },
  { selector: "MemberExpression[property.value='randomUUID']", message: clockMessage },
  { selector: "MemberExpression[property.value='getRandomValues']", message: clockMessage },
  {
    selector:
      "MemberExpression[object.name='globalThis'][property.name=/^(Date|performance|crypto)$/]",
    message: clockMessage,
  },
];
const reactionRules = [
  {
    selector: "ImportSpecifier[imported.name='reactionsForDrawing']",
    message: 'reactionsForDrawing exposes both partners reactions; only drawing code may use it.',
  },
  {
    selector: "MemberExpression[property.name='reactionsForDrawing']",
    message: 'reactionsForDrawing exposes both partners reactions; only drawing code may use it.',
  },
  {
    selector: "MemberExpression[property.value='reactionsForDrawing']",
    message: 'reactionsForDrawing exposes both partners reactions; only drawing code may use it.',
  },
  {
    selector: "Property[key.name='reactionsForDrawing']",
    message: 'reactionsForDrawing exposes both partners reactions; only drawing code may use it.',
  },
  {
    selector: "ExportSpecifier[local.name='reactionsForDrawing']",
    message: 'reactionsForDrawing exposes both partners reactions; only drawing code may use it.',
  },
];
// Screens must not read the partner's raw reaction from the state map either.
const rawReactionRule = [
  {
    selector: "MemberExpression[property.name='reactions']",
    message: "Use reactionView: the raw reactions map holds the partner's single answer.",
  },
];

export default tseslint.config(
  {
    ignores: [
      '.worktrees/**',
      '.superpowers/**',
      '.codegraph/**',
      'docs/design/**', // mockup tooling, rendered by hand; not linted in CI
      'spikes/**',
      '**/node_modules/**',
      '**/.scratch/**', // local build scratch copies (app/scripts), never source
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.expo/**',
      '**/.wrangler/**',
      'app/ios/**',
      'app/android/**',
      'app/expo-env.d.ts',
      'relay/worker-configuration.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['*.{js,mjs,cjs}', '**/*.config.{js,mjs,cjs}'],
    languageOptions: { globals: globals.node },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Expo config plugins (CommonJS, loaded by Node at prebuild) and build scripts run in Node.
    files: ['app/plugins/**/*.{js,cjs}', 'app/scripts/**/*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.node },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['core/**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': pureCoreRestrictedImports,
      'no-restricted-syntax': [
        'error',
        {
          selector: `ImportExpression > Literal.source[value=/${dynamicImportRegex}/]`,
          message: 'core must stay free of React, React Native and Expo.',
        },
        {
          selector: `CallExpression[callee.name='require'] > Literal:first-child[value=/${dynamicImportRegex}/]`,
          message: 'core must stay free of React, React Native and Expo.',
        },
      ],
    },
  },
  {
    // Library code only: tests and tool config may use Node.
    files: ['core/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...bannedPaths,
            ...nodeImports.map((name) => ({
              name,
              message: 'core/src must not use Node APIs.',
            })),
          ],
          patterns: [
            ...bannedPatterns,
            { group: ['node:*'], message: 'core/src must not use Node APIs.' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...['document', 'window', 'process', 'Buffer'].map((name) => ({
          name,
          message: 'core/src must not use DOM or Node globals.',
        })),
      ],
      // Time and randomness are always passed in, so every result is repeatable.
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'core/src takes the time as an argument.' },
        {
          object: 'Math',
          property: 'random',
          message: 'core/src takes a random source as an argument.',
        },
        {
          object: 'crypto',
          property: 'getRandomValues',
          message: 'core/src takes a random source as an argument.',
        },
      ],
    },
  },
  {
    // Time and randomness reach core only as arguments, so results are repeatable.
    files: ['core/src/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', ...dynamicImportRules, ...clockRules] },
  },
  {
    // A partner's single reaction must not reach a screen: only drawing code may read both.
    files: ['core/src/**/*.ts'],
    ignores: [
      'core/src/views.ts',
      'core/src/draw.ts',
      'core/src/decision-drafts.ts',
      'core/src/index.ts',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...dynamicImportRules, ...clockRules, ...reactionRules],
    },
  },
  {
    // The relay is an independent reading of the sync spec: it must not borrow core's wire code.
    // relay/test may import core (the two-phone simulation runs the real drivers against it).
    files: ['relay/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@buridan/core',
              message: 'relay/src must stay independent of core; only relay/test may import it.',
            },
          ],
          patterns: [
            {
              group: ['@buridan/core/*', '**/core/src/**', '**/core/test/**'],
              message: 'relay/src must stay independent of core; only relay/test may import it.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['app/**/*.{ts,tsx,js,jsx}'],
    rules: { 'no-restricted-syntax': ['error', ...reactionRules, ...rawReactionRule] },
  },
  {
    // The runtime holds the seeds and the couple key: it logs through `log()` only, and no secret
    // typed identifier goes into a template string (app-runtime design 7).
    files: ['app/src/runtime/**/*.{ts,tsx}'],
    rules: {
      'no-console': 'error',
      'no-restricted-syntax': [
        'error',
        ...reactionRules,
        ...rawReactionRule,
        {
          selector: `TemplateLiteral Identifier[name=${secretNameRegex}]`,
          message: 'A secret-typed value must not be placed in a template string.',
        },
      ],
    },
  },
);
