import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import clientIconImports from './eslint/client-icon-imports.cjs';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/*.min.js',
      '**/.expo/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['apps/client/**'],
    rules: clientIconImports,
  },
  {
    // Metro, Babel, and Jest load these tool configs as CommonJS in Node.
    files: [
      'apps/client/*.config.js',
      'apps/client/source-config.js',
      'packages/*/babel.config.cjs',
    ],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        require: 'readonly',
        module: 'writable',
        __dirname: 'readonly',
        process: 'readonly',
        URL: 'readonly',
      },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Jest mock factories and fixtures load modules with require().
    files: ['apps/client/tests/**'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Plain scripts served as-is to the browser (theme boot, FR-039).
    files: ['apps/client/public/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { document: 'readonly', localStorage: 'readonly' },
    },
  },
);
