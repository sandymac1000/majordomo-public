/**
 * promotion.js — Hebbian promotion ladder for agent memory
 *
 * THREE-LEVEL MEMORY ARCHITECTURE:
 *
 *   L1: Episodic   (agent_memory, key prefix 'refl_')
 *       Ebbinghaus-decayed. A reflection filed here after an interaction.
 *       Same lesson from same agent reinforces the existing entry (stability grows)
 *       rather than creating a duplicate. This is spaced repetition applied to
 *       agent self-knowledge: the lesson that keeps coming up earns promotion.
 *
 *   L2: Semantic   (user_prefs, category='promotion_candidate')
 *       Persistent, not injected into every call. Pending human review.
 *       Auto-promoted from L1 when stability >= threshold AND access_count >= threshold.
 *
 *   L3: Procedural (soul doc, '## Learned behaviours' section)
 *       Injected on every agent call. Never decayed. Character-level.
 *       Human-approved only — the user owns what becomes character.
 *
 * PROMOTION SIGNAL:
 *   Ebbinghaus stability is the evidence that a lesson belongs in character.
 *   A reflection with stability=8 has been reinforced ~10 times — the agent
 *   has re-learned the same lesson repeatedly. That consolidation is the signal.
 *   "Neurons that fire together wire together" — implemented.
 *
 * ALIGNMENT:
 *   L1→L2 is automated (daily sweep).
 *   L2→L3 is human-reviewed (System tab, the user approves).
 *   Soul files cannot be modified without explicit human acceptance.
 *
 * REFLECTION FILING:
 *   Agents append [LEARN: one sentence] to their response when they notice
 *   something about their own operating patterns. The concierge strips this
 *   before displaying and calls fileReflection() with the extracted text.
 */

import db from './db.js'
import { readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { reinforce } from './ebbinghaus.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SOULS_DIR = join(__dirname, '../../config/souls')

export const PROMOTION_STABILITY    = 5.0   // ~8–10 reinforcements from S=1.0
export const PROMOTION_ACCESS_COUNT = 6     // must have been reinforced at least 6×
export const REFLECTION_PREFIX      = 'refl_'
export const REJECTED_MARKER        = '[REJECTED]'

// ─── L1: File a reflection ────────────────────────────────────────────────────

/**
 * File a reflection for an agent.
 *
 * Key is derived from the text content — same lesson from same agent reinforces
 * the existing entry rather than creating a duplicate. This is the core property:
 * repetition builds stability, stability triggers promotion.
 *
 * @param {string} agentId — e.g. 'linda', 'mind_coach'
 * @param {string} text    — one-sentence reflection
 */
export function fileReflection(agentId, text) {
  if (!agentId || !text?.trim()) return null

  const cleaned = text.trim()

  // Reject if this is a previously rejected lesson
  if (cleaned === REJECTED_MARKER) return null

  // Key: slug of first 60 chars — same lesson = same key = reinforcement, not duplication
  const slug = cleaned.toLowerCase().slice(0, 60)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
  const key = `${REFLECTION_PREFIX}${slug}`

  const existing = db.prepare(
    `SELECT stability, access_count, value FROM agent_memory WHERE agent_id=? AND key=?`
  ).get(agentId, key)

  // Don't re-file rejected reflections
  if (existing?.value === REJECTED_MARKER) return null

  if (existing) {
    const n    = (existing.access_count || 0) + 1
    const newS = reinforce(existing.stability || 1.0, n)
    db.prepare(`
      UPDATE agent_memory
      SET access_count  = ?,
          stability     = ?,
          last_accessed = datetime('now'),
          value         = ?
      WHERE agent_id=? AND key=?
    `).run(n, newS, cleaned, agentId, key)
  } else {
    db.prepare(`
      INSERT INTO agent_memory
        (agent_id, key, value, stability, access_count, last_accessed, updated_at)
      VALUES (?, ?, ?, 1.0, 1, datetime('now'), datetime('now'))
    `).run(agentId, key, cleaned)
  }

  return key
}

/**
 * Extract [LEARN: text] markers from an agent response, file each as a reflection,
 * and return the cleaned response text (markers stripped).
 *
 * Agents append these voluntarily when they notice something about their own behaviour.
 * The concierge calls this before displaying the response to the user.
 */
export function extractAndFileReflections(agentId, responseText) {
  if (!responseText) return { cleaned: responseText, lessons: [] }

  const lessons = []
  const pattern = /\[LEARN:\s*([^\]]+)\]/gi

  let match
  while ((match = pattern.exec(responseText)) !== null) {
    const lesson = match[1].trim()
    lessons.push(lesson)
    fileReflection(agentId, lesson)
  }

  const cleaned = responseText
    .replace(/\[LEARN:[^\]]+\]/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { cleaned, lessons }
}

// ─── L1→L2: Promotion candidates (daily sweep) ───────────────────────────────

/**
 * Get all L1 reflections above promotion thresholds.
 * Called by daily-maintenance.sh.
 */
export function getL1Candidates() {
  return db.prepare(`
    SELECT * FROM agent_memory
    WHERE key LIKE '${REFLECTION_PREFIX}%'
      AND value != '${REJECTED_MARKER}'
      AND stability     >= ?
      AND access_count  >= ?
    ORDER BY stability DESC
  `).all(PROMOTION_STABILITY, PROMOTION_ACCESS_COUNT)
}

/**
 * Promote a L1 reflection to L2 (user_prefs with category='promotion_candidate').
 * Idempotent — won't duplicate if already in L2.
 */
export function promoteL1toL2(agentId, key) {
  const row = db.prepare(
    `SELECT * FROM agent_memory WHERE agent_id=? AND key=?`
  ).get(agentId, key)
  if (!row || row.value === REJECTED_MARKER) return

  // Deduplicate by text content
  const existing = db.prepare(`
    SELECT id FROM user_prefs
    WHERE category = 'promotion_candidate'
      AND content LIKE ?
  `).get(`%${row.value.slice(0, 40).replace(/'/g, "''")}%`)

  if (existing) return   // already queued

  const payload = JSON.stringify({
    text:        row.value,
    agentId,
    key,
    stability:   row.stability,
    accessCount: row.access_count,
  })

  db.prepare(`
    INSERT OR IGNORE INTO user_prefs (category, content, confidence, frequency, last_seen)
    VALUES ('promotion_candidate', ?, ?, ?, datetime('now'))
  `).run(payload, Math.min(row.stability / 10, 1.0), row.access_count)
}

// ─── L2: Query candidates ─────────────────────────────────────────────────────

/**
 * Get all L2 promotion candidates pending human review.
 */
export function getPromotionCandidates() {
  const rows = db.prepare(`
    SELECT id, content, frequency, last_seen
    FROM user_prefs
    WHERE category = 'promotion_candidate'
    ORDER BY frequency DESC
  `).all()

  return rows.map(r => {
    try {
      const d = JSON.parse(r.content)
      return { id: r.id, text: d.text, agentId: d.agentId, key: d.key,
               stability: d.stability, accessCount: d.accessCount,
               reinforced: r.frequency, lastSeen: r.last_seen }
    } catch {
      return { id: r.id, text: r.content, reinforced: r.frequency, lastSeen: r.last_seen }
    }
  })
}

// ─── L2→L3: Accept / Reject ───────────────────────────────────────────────────

/**
 * Accept a promotion: appends to the agent's soul doc "Learned behaviours" section.
 * Removes from L2 (user_prefs) and L1 (agent_memory) — it is now structural.
 *
 * The soul doc gains a clearly-demarked section at the bottom, separate from
 * the hand-authored character so the user can see what the system learned vs. wrote.
 */
export function acceptPromotion(id, editedText = null) {
  const row = db.prepare(
    `SELECT * FROM user_prefs WHERE id=? AND category='promotion_candidate'`
  ).get(id)
  if (!row) throw new Error('Promotion candidate not found')

  let data
  try { data = JSON.parse(row.content) } catch {
    throw new Error('Malformed promotion record')
  }

  const text      = editedText?.trim() || data.text
  const agentName = data.agentId

  // Load soul
  const soulPath = join(SOULS_DIR, `${agentName}.md`)
  let soul
  try { soul = readFileSync(soulPath, 'utf8') } catch {
    throw new Error(`Soul file not found: ${agentName}`)
  }

  const today = new Date().toISOString().slice(0, 10)
  const entry = `- [${today}] ${text} *(reinforced ${data.accessCount}×)*`

  const MARKER = '## Learned behaviours'
  const NOTE   = '<!-- promoted from memory — the user approved; edit or delete lines freely -->'

  if (soul.includes(MARKER)) {
    // Insert after the marker line (and the NOTE if present)
    soul = soul.replace(
      new RegExp(`(${MARKER}\\n(?:${NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n)?)`),
      `$1${entry}\n`
    )
  } else {
    soul = soul.trimEnd() + `\n\n${MARKER}\n${NOTE}\n${entry}\n`
  }

  writeFileSync(soulPath, soul)

  // Clean up L2 and L1
  db.prepare(`DELETE FROM user_prefs WHERE id=?`).run(id)
  if (data.key && data.agentId) {
    db.prepare(`DELETE FROM agent_memory WHERE agent_id=? AND key=?`).run(data.agentId, data.key)
  }

  return { agentId: agentName, text }
}

/**
 * Reject a promotion: removes from L2, marks L1 entry as rejected so
 * the same lesson won't be re-promoted even if the agent re-files it.
 */
export function rejectPromotion(id) {
  const row = db.prepare(
    `SELECT * FROM user_prefs WHERE id=? AND category='promotion_candidate'`
  ).get(id)
  if (!row) throw new Error('Promotion candidate not found')

  let data = {}
  try { data = JSON.parse(row.content) } catch { /* ok */ }

  if (data.key && data.agentId) {
    db.prepare(`
      UPDATE agent_memory
      SET value = '${REJECTED_MARKER}', stability = 0
      WHERE agent_id=? AND key=?
    `).run(data.agentId, data.key)
  }

  db.prepare(`DELETE FROM user_prefs WHERE id=?`).run(id)
  return { ok: true }
}
