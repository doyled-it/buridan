import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Single flat config for the whole repository. Packages add only overrides.
const nativeImports = [
  { name: 'react-native', message: 'core must stay free of React Native.' },
  { name: 'expo', message: 'core must stay free of Expo.' },
];

export default tseslint.config(
  {
    ignores: [
      '.worktrees/**',
      '.superpowers/**',
      '.codegraph/**',
      '**/node_modules/**',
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
    files: ['core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: nativeImports,
          patterns: [
            {
              group: ['react-native/*', 'react-native-*', 'expo-*', 'expo/*', '@expo/*'],
              message: 'core must stay free of React Native and Expo.',
            },
          ],
        },
      ],
    },
  },
);
