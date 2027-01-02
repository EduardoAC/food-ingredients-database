import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { defineConfig } from 'vite'
import { repoContent } from './plugins/repoContent'

const siteDir = fileURLToPath(new URL('.', import.meta.url))
const repoRoot = path.resolve(siteDir, '..')

const pages = ['index', 'ingredients', 'agents', 'skills', 'roadmap']

// Project pages are served from /<repo>/ on GitHub Pages. SITE_BASE overrides it,
// for example SITE_BASE=/ for a custom domain.
export default defineConfig({
  base: process.env.SITE_BASE ?? '/food-ingredients-database/',
  plugins: [repoContent({ repoRoot })],
  server: {
    fs: { allow: [repoRoot] }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: Object.fromEntries(
        pages.map((page) => [page, path.resolve(siteDir, `${page}.html`)])
      )
    }
  }
})
