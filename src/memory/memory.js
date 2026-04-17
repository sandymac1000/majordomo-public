import Database from 'better-sqlite3'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DB_PATH = join(__dirname, '../../majordomo.sqlite')

const db = new Database(DB_PATH)

db.exec(`
  CREATE TABLE IF NOT EXISTS preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    confidence REAL DEFAULT 1.0,
    frequency INTEGER DEFAULT 1,
    last_seen TEXT DEFAULT (datetime('now')),
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT UNIQUE NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS patterns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    description TEXT NOT NULL,
    frequency INTEGER DEFAULT 1,
    last_seen TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT,
    summary TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS whoop_history (
    date TEXT UNIQUE NOT NULL,
    recovery_score REAL,
    hrv_rmssd REAL,
    resting_hr REAL,
    sleep_performance REAL,
    sleep_efficiency REAL,
    strain REAL,
    raw_json TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`)

  db.prepare(`DELETE FROM events WHERE created_at < datetime('now', '-30 days')`).run()

export function writePreference(category, content) {
  const existing = db.prepare(
    `SELECT id, frequency FROM preferences WHERE category = ? AND content LIKE ?`
  ).get(category, `%${content.slice(0, 30)}%`)
  if (existing) {
    db.prepare(
      `UPDATE preferences SET frequency = frequency + 1, confidence = MIN(1.0, confidence + 0.1), last_seen = datetime('now') WHERE id = ?`
    ).run(existing.id)
  } else {
    db.prepare(`INSERT INTO preferences (category, content) VALUES (?, ?)`).run(category, content)
  }
}

export function writeFact(key, value) {
  db.prepare(
    `INSERT INTO facts (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?, updated_at = datetime('now')`
  ).run(key, value, value)
}

export function writeEvent(sessionId, summary) {
  db.prepare(`INSERT INTO events (session_id, summary) VALUES (?, ?)`).run(sessionId, summary)
}

export function readTopPreferences(limit = 10) {
  return db.prepare(`
    SELECT category, content, confidence, frequency
    FROM preferences ORDER BY confidence * frequency DESC LIMIT ?
  `).all(limit)
}

export function readRecentEvents(limit = 5) {
  return db.prepare(`
    SELECT session_id, summary, created_at FROM events ORDER BY created_at DESC LIMIT ?
  `).all(limit)
}

export function readFacts() {
  return db.prepare(`SELECT key, value FROM facts ORDER BY updated_at DESC`).all()
}


export function saveWhoopSnapshot(data) {
  const date = data.recovery?.created_at?.slice(0,10)
  if (!date) return
  db.prepare(`
    INSERT OR IGNORE INTO whoop_history 
    (date, recovery_score, hrv_rmssd, resting_hr, sleep_performance, sleep_efficiency, strain, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    date,
    data.recovery?.score?.recovery_score ?? null,
    data.recovery?.score?.hrv_rmssd_milli ?? null,
    data.recovery?.score?.resting_heart_rate ?? null,
    data.sleep?.score?.sleep_performance_percentage ?? null,
    data.sleep?.score?.sleep_efficiency_percentage ?? null,
    data.cycle?.score?.strain ?? null,
    JSON.stringify(data)
  )
}

export function getWhoopHistory(days = 30) {
  return db.prepare(`
    SELECT * FROM whoop_history 
    ORDER BY date DESC 
    LIMIT ?
  `).all(days)
}

export function buildMemoryContext() {
  const prefs = readTopPreferences(8)
  const facts = readFacts()
  const events = readRecentEvents(3)
  let ctx = ''
  if (facts.length) {
    ctx += '\n## Known Facts\n'
    facts.forEach(f => { ctx += `- ${f.key}: ${f.value}\n` })
  }
  if (prefs.length) {
    ctx += "\n## Sandy's Preferences\n"
    prefs.forEach(p => { ctx += `- [${p.category}] ${p.content}\n` })
  }
  if (events.length) {
    ctx += '\n## Recent Sessions\n'
    events.forEach(e => { ctx += `- ${e.created_at}: ${e.summary}\n` })
  }
  return ctx
}
