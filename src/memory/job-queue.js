/**
 * job-queue.js — SQLite-backed async job queue
 *
 * Factory pattern: createJobQueue(db) so tests can inject an in-memory db
 * without touching production data.
 *
 * Status transitions:
 *   queued → running → done
 *                    → failed (retries exhausted)
 *   running → queued  (stall recovery: stuck >timeoutMins)
 */

export function createJobQueue(db) {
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

  const enqueue = (type, input = {}, channel = 'telegram', priority = 5) => {
    const stmt = db.prepare(
      `INSERT INTO jobs (type, status, channel, input_json, priority)
       VALUES (?, 'queued', ?, ?, ?)`,
    )
    const info = stmt.run(type, channel, JSON.stringify(input), priority)
    return info.lastInsertRowid
  }

  // Atomically claim the next queued job. Returns the job row or null.
  const claim = () => {
    return db.transaction(() => {
      const job = db.prepare(
        `SELECT * FROM jobs WHERE status='queued' ORDER BY priority ASC, id ASC LIMIT 1`
      ).get()
      if (!job) return null
      db.prepare(
        `UPDATE jobs SET status='running', started_at=datetime('now') WHERE id=?`
      ).run(job.id)
      return { ...job, status: 'running' }
    })()
  }

  const complete = (id, result) => {
    db.prepare(
      `UPDATE jobs SET status='done', result_text=?, done_at=datetime('now') WHERE id=?`
    ).run(String(result ?? ''), id)
  }

  // On failure: retry if retries < max_retries, else mark failed
  const fail = (id, error) => {
    const job = db.prepare(`SELECT retries, max_retries FROM jobs WHERE id=?`).get(id)
    if (!job) return
    if (job.retries < job.max_retries) {
      db.prepare(
        `UPDATE jobs SET status='queued', retries=retries+1, error=?, started_at=NULL WHERE id=?`
      ).run(String(error), id)
    } else {
      db.prepare(
        `UPDATE jobs SET status='failed', error=?, done_at=datetime('now') WHERE id=?`
      ).run(String(error), id)
    }
  }

  // Mark failed immediately — no retry, caller has already sent a notification (notified=1)
  const failImmediate = (id, error) => {
    db.prepare(
      `UPDATE jobs SET status='failed', error=?, done_at=datetime('now'), notified=1 WHERE id=?`
    ).run(String(error), id)
  }

  // Reset jobs stuck in 'running' for longer than timeoutMins — worker crash recovery
  const recoverStalled = (timeoutMins = 5) => {
    const result = db.prepare(
      `UPDATE jobs SET status='queued', started_at=NULL, retries=retries+1
       WHERE status='running'
         AND started_at < datetime('now', ? || ' minutes')
         AND retries < max_retries`
    ).run(`-${timeoutMins}`)
    return result.changes
  }

  // Mark stalled jobs that have exhausted retries as failed
  const failStalled = (timeoutMins = 5) => {
    const result = db.prepare(
      `UPDATE jobs SET status='failed', error='stalled', done_at=datetime('now')
       WHERE status='running'
         AND started_at < datetime('now', ? || ' minutes')
         AND retries >= max_retries`
    ).run(`-${timeoutMins}`)
    return result.changes
  }

  const purgeOld = (days = 1) => {
    const result = db.prepare(
      `DELETE FROM jobs WHERE status IN ('done','failed')
         AND done_at < datetime('now', ? || ' days')`
    ).run(`-${days}`)
    return result.changes
  }

  const pendingCount = () => {
    const row = db.prepare(`SELECT COUNT(*) as n FROM jobs WHERE status='queued'`).get()
    return row.n
  }

  const runningCount = () => {
    const row = db.prepare(`SELECT COUNT(*) as n FROM jobs WHERE status='running'`).get()
    return row.n
  }

  return { enqueue, claim, complete, fail, failImmediate, recoverStalled, failStalled, purgeOld, pendingCount, runningCount }
}

// Production singleton — uses the shared db instance
import productionDb from './db.js'
export default createJobQueue(productionDb)
