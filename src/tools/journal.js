/**
 * journal.js — Majordomo write layer
 *
 * Vault structure:
 *   Journal/YYYY-MM-DD.md     → daily journal (append, timestamped)
 *   Essays/YYYY-MM-DD-slug.md → titled notes and entity records
 *   Aphorisms/index.md        → append-only aphorism list
 *
 * All functions return a result string on success.
 * All functions throw a descriptive Error on failure — never fail silently.
 * OBSIDIAN_URL is ignored — always uses localhost:27123 for server-side writes.
 * The Cloudflare tunnel is for external access only (Vault tab search).
 */

const BASE  = 'http://localhost:27123'
const TOKEN = () => process.env.OBSIDIAN_TOKEN

// --- Core HTTP helpers ---

function authHeaders(contentType = null) {
  const h = { Authorization: `Bearer ${TOKEN()}` }
  if (contentType) h['Content-Type'] = contentType
  return h
}

async function obsidianGet(path) {
  if (!TOKEN()) throw new Error('OBSIDIAN_TOKEN not set')
  const url = `${BASE}/vault/${encodeURIComponent(path)}`
  let r
  try {
    r = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(8000) })
  } catch (e) {
    throw new Error(`Obsidian unreachable — is Obsidian running? (${e.message})`)
  }
  if (r.status === 404) return null
  if (r.status === 401) throw new Error('Obsidian auth failed — check OBSIDIAN_TOKEN')
  if (!r.ok) throw new Error(`Obsidian GET ${path} failed: ${r.status}`)
  return r.text()
}

async function obsidianPut(path, content) {
  if (!TOKEN()) throw new Error('OBSIDIAN_TOKEN not set')
  const url = `${BASE}/vault/${encodeURIComponent(path)}`
  let r
  try {
    r = await fetch(url, {
      method: 'PUT',
      headers: authHeaders('text/markdown'),
      body: content,
      signal: AbortSignal.timeout(8000)
    })
  } catch (e) {
    throw new Error(`Obsidian unreachable — is Obsidian running? (${e.message})`)
  }
  if (r.status === 401) throw new Error('Obsidian auth failed — check OBSIDIAN_TOKEN')
  if (!r.ok) {
    const body = await r.text().catch(() => '')
    throw new Error(`Obsidian PUT ${path} failed: ${r.status} ${body}`)
  }
}

// --- Date/time helpers ---

function today() {
  return new Date().toISOString().slice(0, 10)
}

function timeNow() {
  return new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

function slugify(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// --- Frontmatter detection ---

function hasEntityMetadata(text) {
  return /^(type|state|touch_count|last_touched|tags):/m.test(text)
}

function wrapInFrontmatter(title, date, text) {
  const firstHeading = text.indexOf('##')
  if (firstHeading > 0) {
    const meta = text.slice(0, firstHeading).trim()
    const rest = text.slice(firstHeading)
    return `---\ntitle: ${title}\ndate: ${date}\n${meta}\n---\n\n# ${title}\n\n${rest}\n`
  }
  return `---\ntitle: ${title}\ndate: ${date}\n${text.trim()}\n---\n\n# ${title}\n`
}

// --- Journal ---

export async function appendToJournal(text) {
  const date = today()
  const path = `Journal/${date}.md`
  const existing = await obsidianGet(path)
  const entry = `\n**${timeNow()}** ${text}`

  if (!existing) {
    await obsidianPut(path, `# Journal — ${date}\n${entry}\n`)
  } else {
    await obsidianPut(path, existing.trimEnd() + '\n' + entry + '\n')
  }
  return `Noted in today's journal.`
}

export async function getTodayJournal() {
  const path = `Journal/${today()}.md`
  const content = await obsidianGet(path)
  return content || 'No journal entries yet today.'
}

// --- Essay / Entity notes ---

export async function createEssay(title, text) {
  const date = today()
  const slug = slugify(title)
  const path = `Essays/${date}-${slug}.md`

  const body = hasEntityMetadata(text)
    ? wrapInFrontmatter(title, date, text)
    : `# ${title}\n\n*${date}*\n\n${text}\n`

  await obsidianPut(path, body)
  return `Saved to Essays/${date}-${slug}.md`
}

export async function appendToEssay(title, text) {
  const date = today()
  const slug = slugify(title)
  const path = `Essays/${date}-${slug}.md`
  const existing = await obsidianGet(path)

  if (!existing) return createEssay(title, text)

  await obsidianPut(path, existing.trimEnd() + '\n\n' + text + '\n')
  return `Appended to Essays/${date}-${slug}.md`
}

export async function updateEntityNote(path, { compiledTruth, timelineEntry, metadata }) {
  const existing = await obsidianGet(path)
  if (!existing) throw new Error(`Entity note not found: ${path}`)

  let content = existing

  // Update touch metadata in frontmatter
  if (metadata) {
    content = content
      .replace(/^last_touched:.*$/m, `last_touched: ${today()}`)
      .replace(/^touch_count:\s*(\d+)$/m, (_, n) => `touch_count: ${parseInt(n) + 1}`)
      .replace(/^state:.*$/m, `state: ${metadata.state || 'warm'}`)
  }

  // Update compiled truth section
  if (compiledTruth) {
    const ctMatch = content.match(/## Compiled Truth\n[\s\S]*?(?=\n## |\n---\s*$|$)/)
    if (ctMatch) {
      content = content.replace(
        ctMatch[0],
        `## Compiled Truth\n*Last updated: ${today()}*\n\n${compiledTruth}\n`
      )
    }
  }

  // Append to timeline
  if (timelineEntry) {
    const tlMatch = content.match(/## Timeline\n/)
    if (tlMatch) {
      const tlIndex = content.indexOf('## Timeline\n') + '## Timeline\n'.length
      content = content.slice(0, tlIndex) + `- ${today()}: ${timelineEntry}\n` + content.slice(tlIndex)
    } else {
      content = content.trimEnd() + `\n\n## Timeline\n- ${today()}: ${timelineEntry}\n`
    }
  }

  await obsidianPut(path, content)
  return `Updated entity note: ${path}`
}

export async function listEntityNotes(folder = 'Essays') {
  const url = `${BASE}/vault/${folder}/`
  let r
  try {
    r = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(5000) })
  } catch (e) {
    throw new Error(`Obsidian unreachable: ${e.message}`)
  }
  if (r.status === 404) return []
  if (!r.ok) throw new Error(`Cannot list ${folder}: ${r.status}`)
  const data = await r.json()
  return data.files || []
}

// --- Aphorisms ---

export async function appendAphorism(text) {
  const path = `Aphorisms/index.md`
  const existing = await obsidianGet(path)
  const entry = `- ${today()} — ${text}`

  if (!existing) {
    await obsidianPut(path, `# Aphorisms\n\n${entry}\n`)
  } else {
    await obsidianPut(path, existing.trimEnd() + '\n' + entry + '\n')
  }
  return `Aphorism saved.`
}

// --- Health check (for status dashboard) ---

export async function obsidianHealthCheck() {
  if (!TOKEN()) return { status: 'red', detail: 'OBSIDIAN_TOKEN not set' }
  try {
    const r = await fetch(`${BASE}/vault/`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(3000)
    })
    if (r.status === 401) return { status: 'red', detail: 'Auth failed — token invalid' }
    if (!r.ok) return { status: 'amber', detail: `HTTP ${r.status}` }
    return { status: 'green', detail: 'Obsidian local API reachable' }
  } catch (e) {
    return { status: 'red', detail: `Obsidian unreachable — is it running? (${e.message})` }
  }
}
