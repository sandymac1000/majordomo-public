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
 *   facts           — User stable identity facts (seeded from config/user.json)
 *   sandy_prefs     — User preferences/style (seeded from config/user.json)
 *   whoop_history   — Whoop health time-series
 *   withings_history — Withings weight time-series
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

  CREATE TABLE IF NOT EXISTS sandy_prefs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    category   TEXT NOT NULL,
    content    TEXT NOT NULL,
    confidence REAL    DEFAULT 1.0,
    frequency  INTEGER DEFAULT 1,
    last_seen  TEXT DEFAULT (datetime('now')),
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS whoop_history (
    date             TEXT NOT NULL PRIMARY KEY,
    recovery_score   REAL,
    hrv_rmssd        REAL,
    resting_hr       REAL,
    sleep_performance REAL,
    sleep_efficiency REAL,
    strain           REAL,
    raw_json         TEXT,
    created_at       TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS withings_history (
    date          TEXT NOT NULL PRIMARY KEY,
    weight_kg     REAL,
    fat_percent   REAL,
    fat_mass_kg   REAL,
    muscle_mass_kg REAL,
    hydration_kg  REAL,
    bone_mass_kg  REAL,
    created_at    TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS oura_history (
    date             TEXT NOT NULL PRIMARY KEY,
    readiness_score  REAL,
    hrv_rmssd        REAL,
    resting_hr       REAL,
    spo2_avg         REAL,
    sleep_score      REAL,
    sleep_efficiency REAL,
    deep_sleep_min   REAL,
    rem_sleep_min    REAL,
    breath_avg       REAL,
    raw_json         TEXT,
    created_at       TEXT DEFAULT (datetime('now'))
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

if (!_cols('whoop_history').includes('spo2_percent')) {
  db.exec(`ALTER TABLE whoop_history ADD COLUMN spo2_percent REAL`)
}
// Backfill last_accessed for existing rows that have none
db.prepare(`UPDATE agent_memory SET last_accessed = updated_at WHERE last_accessed IS NULL`).run()

if (!_cols('events').includes('user_message')) {
  db.exec(`ALTER TABLE events ADD COLUMN user_message TEXT`)
}

// Migrate old 'preferences' table data into sandy_prefs if it exists and has the old schema
try {
  const oldPrefs = db.prepare(`SELECT * FROM preferences LIMIT 1`).get()
  if (oldPrefs && 'category' in oldPrefs) {
    const rows = db.prepare(`SELECT category, content, confidence, frequency, last_seen, created_at FROM preferences`).all()
    const insert = db.prepare(`INSERT OR IGNORE INTO sandy_prefs (category, content, confidence, frequency, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    for (const r of rows) insert.run(r.category, r.content, r.confidence, r.frequency, r.last_seen, r.created_at)
  }
} catch { /* preferences table doesn't exist or wrong schema — skip */ }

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
  const rows = db.prepare(`SELECT * FROM agent_memory WHERE agent_id=?`).all(agent_id)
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
  const prefs   = db.prepare(`SELECT category, content FROM sandy_prefs ORDER BY confidence * frequency DESC`).all()

  // Also load from user.json for roles/interests
  let config = {}
  try {
    config = JSON.parse(readFileSync(join(__dirname, '../../config/user.json'), 'utf8'))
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

// Load budget config from user.json
let _budgetConfig = null
function budgetConfig() {
  if (!_budgetConfig) {
    try {
      const cfg = JSON.parse(readFileSync(join(__dirname, '../../config/user.json'), 'utf8'))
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

// --- Health sync staleness ---

export const getHealthSyncAge = () => {
  const row = db.prepare(`SELECT created_at FROM whoop_history ORDER BY created_at DESC LIMIT 1`).get()
  if (!row) return Infinity
  return (Date.now() - new Date(row.created_at).getTime()) / 60000
}

export const getLatestHealthSyncTime = () => {
  const row = db.prepare(`SELECT created_at FROM whoop_history ORDER BY created_at DESC LIMIT 1`).get()
  return row?.created_at || null
}

// --- External agent call tracking (separate from Anthropic token budget) ---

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
  const existing = db.prepare(`SELECT id, frequency FROM sandy_prefs WHERE category=? AND content LIKE ?`).get(category, `%${content.slice(0, 30)}%`)
  if (existing) {
    db.prepare(`UPDATE sandy_prefs SET frequency=frequency+1, confidence=MIN(1.0,confidence+0.1), last_seen=datetime('now') WHERE id=?`).run(existing.id)
  } else {
    db.prepare(`INSERT INTO sandy_prefs (category, content) VALUES (?, ?)`).run(category, content)
  }
}

export default db
