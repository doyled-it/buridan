import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  fetch: 'readonly',
  setTimeout: 'readonly',
  require: 'readonly',
  module: 'writable',
};

export default tseslint.config(
  { ignores: ['node_modules/', '.scratch/', 'ios/', 'android/', '.expo/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Config-time files are plain CommonJS (Expo loads them in Node, which cannot require .ts siblings).
    files: ['src/identity.js', 'plugins/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: nodeGlobals },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: nodeGlobals },
  }
);
