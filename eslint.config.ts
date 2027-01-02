import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import json from '@eslint/json'
import markdown from '@eslint/markdown'
import css from '@eslint/css'
import { defineConfig } from 'eslint/config'
import eslintConfigPrettier from 'eslint-config-prettier'

export default defineConfig([
  {
    // Global ignores for generated output. CHANGELOG.md is written by
    // semantic-release, whose headings (an H1 per minor release, then H3
    // sections) break markdown/heading-increment and markdown/no-multiple-h1.
    ignores: [
      'package-lock.json',
      'CHANGELOG.md',
      'dist/',
      'coverage/',
      'reference/',
      'src/api/**',
      'website/dist/'
    ]
  },
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    plugins: { js },
    extends: ['js/recommended'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } }
  },
  tseslint.configs.recommended,
  {
    files: ['**/*.json'],
    plugins: { json },
    language: 'json/json',
    extends: ['json/recommended']
  },
  {
    files: ['**/*.md'],
    plugins: { markdown },
    language: 'markdown/commonmark',
    languageOptions: { frontmatter: 'yaml' },
    extends: ['markdown/recommended']
  },
  {
    files: ['**/*.css'],
    plugins: { css },
    language: 'css/css',
    extends: ['css/recommended']
  },
  {
    // The showcase site. use-baseline flags properties every current browser has
    // (font-stretch, outline, text-wrap), and no-invalid-properties can't parse var()
    // inside color-mix(). The site targets current browsers only.
    files: ['website/**/*.css'],
    rules: {
      'css/use-baseline': 'off',
      'css/no-invalid-properties': 'off'
    }
  },
  eslintConfigPrettier
])
