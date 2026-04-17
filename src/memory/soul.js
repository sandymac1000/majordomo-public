/**
 * soul.js — Soul file loader with frontmatter parsing
 *
 * Soul files live in config/souls/<agent>.md
 * YAML frontmatter (between --- delimiters) sets model, max_tokens, etc.
 * The rest is the character/system prompt text.
 *
 * Future: soul files will be editable from the System tab in the web console.
 * Hot-reload on file change (via fs.watch) is a planned improvement.
 */

import { readFileSync, readdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SOULS_DIR = join(__dirname, '../../config/souls')

const DEFAULTS = {
  model:      'claude-sonnet-4-6',
  max_tokens: 1024,
}

/**
 * Parse YAML frontmatter from a markdown string.
 * Only handles simple key: value pairs — no nested objects.
 */
function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/m)
  if (!match) return { config: {}, body: text }

  const config = {}
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.+)$/)
    if (kv) {
      const val = kv[2].trim()
      config[kv[1]] = isNaN(val) ? val : Number(val)
    }
  }
  return { config, body: match[2] }
}

/**
 * Load a soul file by agent name.
 * Returns { model, max_tokens, body, raw }
 */
export function loadSoul(agentName) {
  let raw = ''
  try {
    raw = readFileSync(join(SOULS_DIR, `${agentName}.md`), 'utf8')
  } catch {
    return { ...DEFAULTS, body: '', raw: '' }
  }

  const { config, body } = parseFrontmatter(raw)
  return {
    model:      config.model      || DEFAULTS.model,
    max_tokens: config.max_tokens || DEFAULTS.max_tokens,
    body:       body.trim(),
    raw,
  }
}

/**
 * List all available soul files.
 */
export function listSouls() {
  try {
    return readdirSync(SOULS_DIR).filter(f => f.endsWith('.md')).map(f => f.replace('.md', ''))
  } catch { return [] }
}
