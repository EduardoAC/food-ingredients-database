#!/usr/bin/env node
// Fails the build if a bundle in dist/ contains an FDC API key (FDC_API_KEY or
// API_KEY, from the environment or .env), or if the
// bundles no longer read the key from process.env at runtime (which would mean
// it was inlined at build time again).
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const distDir = path.resolve('dist')
const RUNTIME_LOOKUP = 'process.env.FDC_API_KEY'
const KEY_NAMES = ['FDC_API_KEY', 'API_KEY']

function listBundles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) return listBundles(fullPath)
    return entry.name.endsWith('.js') ? [fullPath] : []
  })
}

function readEnvFileKeys() {
  let raw = ''
  try {
    raw = readFileSync(path.resolve('.env'), 'utf-8')
  } catch {
    return []
  }
  return KEY_NAMES.map((name) => {
    const match = new RegExp(
      `^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*)$`,
      'm'
    ).exec(raw)
    return match ? match[1].trim().replace(/^(['"])(.*)\1$/, '$2') : ''
  })
}

let bundles
try {
  bundles = listBundles(distDir)
} catch {
  console.error(`No build output at ${distDir}. Did you run the build step?`)
  process.exit(1)
}

const knownKeys = [
  ...KEY_NAMES.map((name) => process.env[name]),
  ...readEnvFileKeys()
].filter((key) => typeof key === 'string' && key.length >= 8)

const problems = []
for (const bundle of bundles) {
  const contents = readFileSync(bundle, 'utf-8')
  const relative = path.relative(process.cwd(), bundle)
  if (knownKeys.some((key) => contents.includes(key))) {
    problems.push(`${relative} contains the API key`)
  }
  if (!contents.includes(RUNTIME_LOOKUP)) {
    problems.push(`${relative} does not read ${RUNTIME_LOOKUP} at runtime`)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`✖ ${problem}`)
  process.exit(1)
}

console.log(`No API key found in ${bundles.length} bundles ✅`)
