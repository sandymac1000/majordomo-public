import 'dotenv/config'

const BASE_URL = process.env.OBSIDIAN_URL
const TOKEN = process.env.OBSIDIAN_TOKEN

async function obsidianFetch(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Authorization': `Bearer ${TOKEN}`,
      ...options.headers,
    },
  })
  if (!res.ok) throw new Error(`Obsidian API error: ${res.status} ${await res.text()}`)
  const text = await res.text()
  try { return JSON.parse(text) } catch { return text }
}

export async function writeNote(path, content) {
  return obsidianFetch(`/vault/${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown' },
    body: content,
  })
}

export async function readNote(path) {
  return obsidianFetch(`/vault/${path}`)
}

export async function searchVault(query) {
  // v3.5.0+: POST /search/ with JSON Logic (search/simple GET was removed)
  const LOCAL = 'http://localhost:27123'
  const res = await fetch(`${LOCAL}/search/`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${TOKEN}`,
      'Content-Type': 'application/vnd.olrapi.jsonlogic+json',
    },
    body: JSON.stringify({ 'in': [query, { 'var': 'content' }] }),
  })
  if (!res.ok) throw new Error(`Obsidian search error: ${res.status}`)
  const results = await res.json()
  // Return matching filenames as { filename, name, excerpt } to match old format
  return results
    .filter(r => r.result)
    .map(r => ({
      filename: r.filename,
      name: r.filename.split('/').pop().replace('.md', ''),
      excerpt: '',
    }))
}

export async function listFolder(folder) {
  return obsidianFetch(`/vault/${folder ? folder + '/' : ''}`)
}

/**
 * Touch a vault note — update its Ebbinghaus frontmatter fields.
 * Called whenever a note is read by an agent, reinforcing its stability.
 *
 * Updates: touch_count, last_touched, stability
 * Uses the same reinforcement formula as agent_memory: S' = S × (1 + 0.3/√n)
 *
 * Non-fatal: if the note has no frontmatter or the write fails, silently returns.
 */
export async function touchNote(path) {
  let content
  try { content = await readNote(path) } catch { return }
  if (typeof content !== 'string' || !content.includes('---')) return

  const today = new Date().toISOString().slice(0, 10)

  const countMatch = content.match(/^touch_count:\s*(\d+)/m)
  const stabMatch  = content.match(/^stability:\s*([\d.]+)/m)

  const oldCount = countMatch ? parseInt(countMatch[1])    : 0
  const oldStab  = stabMatch  ? parseFloat(stabMatch[1])   : 1.0
  const newCount = oldCount + 1
  const newStab  = oldStab * (1 + 0.3 / Math.sqrt(Math.max(newCount, 1)))
  const newStabR = Math.round(newStab * 100) / 100

  let updated = content

  if (countMatch) {
    updated = updated.replace(/^touch_count:\s*\d+/m,  `touch_count: ${newCount}`)
  } else {
    updated = updated.replace(/^---\n/, `---\ntouch_count: ${newCount}\n`)
  }

  if (updated.match(/^last_touched:/m)) {
    updated = updated.replace(/^last_touched:\s*.+/m, `last_touched: ${today}`)
  } else {
    updated = updated.replace(/^---\n/, `---\nlast_touched: ${today}\n`)
  }

  if (stabMatch) {
    updated = updated.replace(/^stability:\s*[\d.]+/m, `stability: ${newStabR}`)
  } else {
    updated = updated.replace(/^---\n/, `---\nstability: ${newStabR}\n`)
  }

  try { await writeNote(path, updated) } catch { /* non-fatal */ }
}
