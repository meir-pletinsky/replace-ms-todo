import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: ['dist', 'dist-fake', 'coverage', 'playwright-report', 'test-results', 'node_modules'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-restricted-globals': [
        'error',
        { name: 'localStorage', message: 'AltToDo never persists anything (spec §1, §10).' },
        { name: 'sessionStorage', message: 'AltToDo never persists anything (spec §1, §10).' },
        { name: 'indexedDB', message: 'AltToDo never persists anything (spec §1, §10).' },
        { name: 'caches', message: 'AltToDo never persists anything (spec §1, §10).' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'window', property: 'localStorage', message: 'No persistence (spec §10).' },
        { object: 'window', property: 'sessionStorage', message: 'No persistence (spec §10).' },
        { object: 'window', property: 'indexedDB', message: 'No persistence (spec §10).' },
        { object: 'document', property: 'cookie', message: 'No persistence (spec §10).' },
      ],
    },
  },
  {
    // The only documented exception: the Google sign-in cache (spec §1 principle 6).
    files: ['src/auth/sessionCache.ts'],
    rules: { 'no-restricted-globals': 'off', 'no-restricted-properties': 'off' },
  },
  {
    files: ['**/*.test.{ts,tsx}', 'src/test/**', 'e2e/**', 'src/fake/**'],
    rules: { 'no-restricted-globals': 'off', 'no-restricted-properties': 'off' },
  },
  {
    files: ['*.config.{js,ts}', 'scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  prettier,
);
