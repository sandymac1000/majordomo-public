/**
 * db.js — Majordomo unified memory and persistence layer
 *
 * Single source of truth for all SQLite operations.
 * Replaces the old memory.js module (which is now retired).
 *
 * Tables:
 *   events          — interaction log, all channels
 *   agent_memory    — agent KV store with Ebbinghaus decay fields
 *   token_budget    — daily token tracking + extensions
 *   facts           — user's stable identity facts (seeded from config/user.json)
 *   user_prefs      — user's preferences/style (seeded from config/user.json)
 */

import Database from 'better-sqlite3'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { readFileSync } from 'fs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const db = new Database(join(__dirname, '../../majordomo.sqlite'))

// --- Schema ---

db.exec(`
  CREATE TABLE IF NOT EXISTS events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id     TEXT,
    type         TEXT,
    summary      TEXT,
    user_message TEXT,
    created_at   TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS agent_memory (
    agent_id      TEXT    NOT NULL,
    key           TEXT    NOT NULL,
    value         TEXT    NOT NULL,
    stability     REAL    DEFAULT 1.0,
    access_count  INTEGER DEFAULT 0,
    last_accessed TEXT    DEFAULT (datetime('now')),
    updated_at    TEXT    DEFAULT (datetime('now')),
    PRIMARY KEY (agent_id, key)
  );

  CREATE TABLE IF NOT EXISTS token_budget (
    date        TEXT PRIMARY KEY,
    total_used  INTEGER DEFAULT 0,
    daily_limit INTEGER DEFAULT 100000
  );

  CREATE TABLE IF NOT EXISTS channel_state (
    channel      TEXT PRIMARY KEY,
    active_agent TEXT,
    last_message INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS facts (
    key        TEXT UNIQUE NOT NULL,
    value      TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS user_prefs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    category   TEXT NOT NULL,
    content    TEXT NOT NULL,
    confidence REAL    DEFAULT 1.0,
    frequency  INTEGER DEFAULT 1,
    last_seen  TEXT DEFAULT (datetime('now')),
    created_at TEXT DEFAULT (datetime('now'))
  );
`)

// --- Migrations — add columns to existing tables safely ---

const _cols = name => db.prepare(`PRAGMA table_info(${name})`).all().map(c => c.name)

for (const [col, def] of [
  ['stability',     'REAL DEFAULT 1.0'],
  ['access_count',  'INTEGER DEFAULT 0'],
  ['last_accessed', 'TEXT'],
]) {
  if (!_cols('agent_memory').includes(col)) {
    db.exec(`ALTER TABLE agent_memory ADD COLUMN ${col} ${def}`)
  }
}

// Job queue — async task execution with retry and stall recovery
db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    type        TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'queued',
    channel     TEXT    NOT NULL,
    input_json  TEXT    NOT NULL DEFAULT '{}',
    result_text TEXT,
    error       TEXT,
    priority    INTEGER NOT NULL DEFAULT 5,
    retries     INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 2,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    started_at  TEXT,
    done_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS jobs_status_priority ON jobs(status, priority, id);
`)

// Agent outcome log — feeds reliability scoring in the router
db.exec(`
  CREATE TABLE IF NOT EXISTS agent_outcomes (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id  TEXT NOT NULL,
    job_type  TEXT NOT NULL,
    success   INTEGER NOT NULL,
    ts        TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS agent_outcomes_agent_ts ON agent_outcomes(agent_id, ts);
`)

// Backfill last_accessed for existing rows that have none
db.prepare(`UPDATE agent_memory SET last_accessed = updated_at WHERE last_accessed IS NULL`).run()

// notified flag — prevents notifyFailures() from spamming the same failure
if (!_cols('jobs').includes('notified')) {
  db.exec(`ALTER TABLE jobs ADD COLUMN notified INTEGER DEFAULT 0`)
  // Mark all existing failed jobs as already notified so we don't replay history
  db.prepare(`UPDATE jobs SET notified=1 WHERE status='failed'`).run()
}

if (!_cols('events').includes('user_message')) {
  db.exec(`ALTER TABLE events ADD COLUMN user_message TEXT`)
}

// Deduplicate user_prefs — writePreference() had a LIKE-match bug that created duplicates.
// Keep the oldest row per (category, content), then enforce uniqueness going forward.
try {
  db.exec(`DELETE FROM user_prefs WHERE id NOT IN (SELECT MIN(id) FROM user_prefs GROUP BY category, content)`)
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prefs_uniq ON user_prefs(category, content)`)
} catch { /* index may already exist */ }

// --- Events ---

export const logEvent = (agent_id, type, summary, user_message = null) => {
  db.prepare(`INSERT INTO events (agent_id, type, summary, user_message) VALUES (?, ?, ?, ?)`)
    .run(agent_id, type, String(summary ?? ''), user_message)
}

export const getRecentExchanges = (limit = 3) => {
  return db.prepare(`
    SELECT user_message, summary, created_at, type FROM events
    WHERE agent_id IN ('user', 'concierge')
    AND type IN ('whatsapp', 'telegram', 'chat', 'web')
    AND user_message IS NOT NULL
    ORDER BY id DESC LIMIT ?
  `).all(limit).reverse()
}

// Legacy alias
export const getRecentWhatsAppExchanges = getRecentExchanges

// --- Agent memory (Ebbinghaus-ready KV) ---

export const getPreference = (agent_id, key) => {
  const row = db.prepare(`SELECT value FROM agent_memory WHERE agent_id=? AND key=?`).get(agent_id, key)
  if (row) {
    // Reinforce — increment access count, update last_accessed, grow stability
    db.prepare(`
      UPDATE agent_memory
      SET access_count  = access_count + 1,
          last_accessed = datetime('now'),
          stability     = stability * (1.0 + 0.3 / MAX(1, SQRT(access_count)))
      WHERE agent_id=? AND key=?
    `).run(agent_id, key)
  }
  return row?.value
}

export const setPreference = (agent_id, key, value) => {
  db.prepare(`
    INSERT INTO agent_memory (agent_id, key, value, access_count, last_accessed, updated_at)
    VALUES (?, ?, ?, 1, datetime('now'), datetime('now'))
    ON CONFLICT(agent_id, key) DO UPDATE SET
      value        = excluded.value,
      access_count = access_count + 1,
      last_accessed = datetime('now'),
      updated_at   = datetime('now')
  `).run(agent_id, key, String(value))
}

/**
 * Load all memories for an agent, filtered by Ebbinghaus retention threshold.
 * retention = e^(-days_since_access / stability)
 * Memories below threshold are still returned but flagged as fading.
 */
export const loadAgentMemory = (agent_id, threshold = 0.1) => {
  // ORDER BY stability DESC so the cap keeps the most consolidated memories if we ever hit it
  const rows = db.prepare(`SELECT * FROM agent_memory WHERE agent_id=? ORDER BY stability DESC LIMIT 30`).all(agent_id)
  const now = Date.now()
  return rows.map(r => {
    const daysSince = (now - new Date(r.last_accessed).getTime()) / 86400000
    const retention = Math.exp(-daysSince / Math.max(r.stability, 0.1))
    return { ...r, retention, fading: retention < threshold }
  }).sort((a, b) => b.retention - a.retention)
}

// --- User profile (unified context for agent system prompts) ---

export const getUserProfile = () => {
  const facts   = db.prepare(`SELECT key, value FROM facts ORDER BY updated_at DESC`).all()
  const prefs   = db.prepare(`SELECT DISTINCT category, content FROM user_prefs ORDER BY confidence * frequency DESC LIMIT 120`).all()

  // Also load from sandy.json for roles/interests
  let config = {}
  try {
    config = JSON.parse(readFileSync(join(__dirname, '../../config/sandy.json'), 'utf8'))
  } catch { /* config not available */ }

  let profile = '## User Profile\n\n'

  if (facts.length) {
    const factMap = Object.fromEntries(facts.map(f => [f.key, f.value]))
    profile += `**Identity:** ${factMap.full_name || config.name || 'User'}. `
    if (factMap.background) profile += `${factMap.background}. `
    if (factMap.location)   profile += `${factMap.location}. `
    profile += '\n\n'
    if (factMap.roles)   profile += `**Roles:** ${factMap.roles}\n\n`
    if (factMap.boards || config.roles) profile += `**Boards:** ${factMap.boards || config.roles?.join(', ')}\n\n`
    if (factMap.boat)    profile += `**Boat:** ${factMap.boat}\n\n`
  }

  if (config.interests?.length) {
    profile += `**Interests:** ${config.interests.join(', ')}\n\n`
  }

  // Group preferences by category
  const byCategory = {}
  for (const p of prefs) {
    if (!byCategory[p.category]) byCategory[p.category] = []
    byCategory[p.category].push(p.content)
  }
  for (const [cat, items] of Object.entries(byCategory)) {
    profile += `**${cat.charAt(0).toUpperCase() + cat.slice(1)}:**\n`
    items.forEach(i => { profile += `- ${i}\n` })
    profile += '\n'
  }

  return profile.trim()
}

// --- Token budget ---

export const trackTokens = (count) => {
  const today = new Date().toISOString().split('T')[0]
  db.prepare(`
    INSERT INTO token_budget (date, total_used) VALUES (?, ?)
    ON CONFLICT(date) DO UPDATE SET total_used = total_used + ?
  `).run(today, count, count)
}

// Load budget config from sandy.json
let _budgetConfig = null
function budgetConfig() {
  if (!_budgetConfig) {
    try {
      const cfg = JSON.parse(readFileSync(join(__dirname, '../../config/sandy.json'), 'utf8'))
      _budgetConfig = cfg.token_budget || {}
    } catch { _budgetConfig = {} }
  }
  return _budgetConfig
}

// Cost estimate per 1M tokens by model (USD)
const MODEL_RATES = {
  'claude-opus-4-6':              { input: 15.00, output: 75.00 },
  'claude-sonnet-4-6':            { input:  3.00, output: 15.00 },
  'claude-haiku-4-5-20251001':    { input:  0.80, output:  4.00 },
}
const GBP_PER_USD = 0.79 // approximate

export const estimateCostGBP = (tokens, model = 'claude-sonnet-4-6') => {
  const rates = MODEL_RATES[model] || MODEL_RATES['claude-sonnet-4-6']
  // Assume 75% input, 25% output as a rough blended rate
  const usd = (tokens * 0.75 * rates.input + tokens * 0.25 * rates.output) / 1_000_000
  return usd * GBP_PER_USD
}

export const getTodayTokens = () => {
  const today = new Date().toISOString().split('T')[0]
  const row   = db.prepare(`SELECT total_used, daily_limit FROM token_budget WHERE date=?`).get(today)
  const used       = row?.total_used || 0
  const limit      = budgetConfig().daily_limit || 200000
  const extensions = getBudgetExtensions()
  const effective  = (budgetConfig().hard_stop_at || 200000) + extensions
  // Blended cost estimate (mix of Sonnet + some Opus + Haiku)
  const costGBP = (used * 0.75 * 4.0 + used * 0.25 * 20.0) / 1_000_000 * GBP_PER_USD
  return {
    total_used:      used,
    daily_limit:     limit,
    effective_limit: effective,
    extensions,
    cost_gbp:        Math.round(costGBP * 100) / 100,
  }
}

export const getBudgetExtensions = () => {
  const today = new Date().toISOString().slice(0, 10)
  const row = db.prepare(`
    SELECT SUM(CAST(summary AS INTEGER)) as total
    FROM events WHERE agent_id='budget' AND type='extension' AND date(created_at)=?
  `).get(today)
  return row?.total || 0
}

export const addBudgetExtension = (tokens) => {
  const size = tokens || budgetConfig().extension_size || 50000
  db.prepare(`INSERT INTO events (agent_id, type, summary) VALUES ('budget','extension',?)`)
    .run(String(size))
  return size
}

export const getEffectiveBudgetLimit = () => {
  return (budgetConfig().hard_stop_at || 200000) + getBudgetExtensions()
}

// --- Facts / prefs write (for seed script and future console editing) ---

// --- Sticky agent context ---

const STICKY_TIMEOUT_MS = 30 * 60 * 1000  // 30 min inactivity resets to MD

export const getStickyAgent = (channel) => {
  const row = db.prepare(`SELECT active_agent, last_message FROM channel_state WHERE channel=?`).get(channel)
  if (!row || !row.active_agent) return null
  const age = Date.now() - (row.last_message || 0)   // stored as Unix ms — no timezone ambiguity
  if (age > STICKY_TIMEOUT_MS) {
    db.prepare(`DELETE FROM channel_state WHERE channel=?`).run(channel)
    return null
  }
  return row.active_agent
}

export const setStickyAgent = (channel, agentName) => {
  db.prepare(`
    INSERT INTO channel_state (channel, active_agent, last_message) VALUES (?, ?, ?)
    ON CONFLICT(channel) DO UPDATE SET active_agent=excluded.active_agent, last_message=excluded.last_message
  `).run(channel, agentName, Date.now())
}

export const clearStickyAgent = (channel) => {
  db.prepare(`DELETE FROM channel_state WHERE channel=?`).run(channel)
}

export const touchStickyAgent = (channel) => {
  db.prepare(`UPDATE channel_state SET last_message=datetime('now') WHERE channel=?`).run(channel)
}

// --- Recent job errors (for concierge self-diagnosis context) ---

export const getRecentJobErrors = (minutesBack = 5) => {
  return db.prepare(
    `SELECT type, error FROM jobs WHERE status='failed' AND done_at > datetime('now', ? || ' minutes') ORDER BY done_at DESC LIMIT 5`
  ).all(`-${minutesBack}`)
}

// --- External agent call tracking (per-agent daily budget, separate from Anthropic tokens) ---

export const trackExternalAgentCall = (agentId) => {
  logEvent(`external:${agentId}`, 'call', agentId)
}

export const getExternalAgentCallCount = (agentId) => {
  const today = new Date().toISOString().slice(0, 10)
  const row = db.prepare(`
    SELECT COUNT(*) as count FROM events
    WHERE agent_id=? AND type='call' AND date(created_at)=?
  `).get(`external:${agentId}`, today)
  return row?.count || 0
}

export const writeFact = (key, value) => {
  db.prepare(`INSERT INTO facts (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=?, updated_at=datetime('now')`).run(key, value, value)
}

export const writePreference = (category, content) => {
  const existing = db.prepare(`SELECT id FROM user_prefs WHERE category=? AND content=?`).get(category, content)
  if (existing) {
    db.prepare(`UPDATE user_prefs SET frequency=frequency+1, confidence=MIN(1.0,confidence+0.1), last_seen=datetime('now') WHERE id=?`).run(existing.id)
  } else {
    db.prepare(`INSERT OR IGNORE INTO user_prefs (category, content) VALUES (?, ?)`).run(category, content)
  }
}

// --- Agent reliability (for router skip logic) ---

const MIN_RELIABILITY_SAMPLES = 5

export const recordOutcome = (agentId, jobType, success) => {
  try {
    db.prepare(`INSERT INTO agent_outcomes (agent_id, job_type, success) VALUES (?, ?, ?)`)
      .run(agentId, jobType, success ? 1 : 0)
  } catch { /* never block the main path */ }
}

// Returns null if fewer than MIN_RELIABILITY_SAMPLES observations in the window —
// callers treat null as "assume reliable" (cold start / insufficient data).
export const getAgentReliability = (agentId, windowDays = 7) => {
  try {
    const cutoff = new Date(Date.now() - windowDays * 86400000).toISOString()
    const row = db.prepare(`
      SELECT COUNT(*) as total, COALESCE(SUM(success), 0) as wins
      FROM agent_outcomes WHERE agent_id = ? AND ts > ?
    `).get(agentId, cutoff)
    if (!row || row.total < MIN_RELIABILITY_SAMPLES) return null
    return row.wins / row.total
  } catch { return null }
}

export default db
