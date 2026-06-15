/**
 * worker.js — Job queue worker
 *
 * Polls SQLite every 500ms, claims jobs, executes them, notifies the channel.
 * Max concurrency: config.job_queue.max_concurrent (default 3).
 *
 * Job types and their execution paths:
 *   morning_brief  — cache check first; assemble inline if miss (no MD routing)
 *   note           — appendToJournal / appendAphorism
 *   task           — createTask
 *   everything else — runConcierge (orchestrator calls specialists, relays verbatim)
 *
 * For 'concierge' jobs, runConcierge already knows the channel — we pass
 * suppressSend=true so the worker (not runConcierge) controls delivery.
 * This prevents double-sends.
 */

import { readFileSync }        from 'fs'
import { join, dirname }       from 'path'
import { fileURLToPath }       from 'url'
import queue                   from '../memory/job-queue.js'
import { sendTelegram }        from '../tools/telegram.js'
import { sendWhatsApp }        from '../tools/whatsapp.js'
import { createAgentContext }  from '../memory/agent-context.js'
import { getPreference, setPreference, logEvent, getTodayTokens, getEffectiveBudgetLimit, recordOutcome } from '../memory/db.js'

const __dirname  = dirname(fileURLToPath(import.meta.url))
const configPath = join(__dirname, '../../config/sandy.json')

function loadConfig() {
  try { return JSON.parse(readFileSync(configPath, 'utf8')) } catch { return {} }
}

// Truncate to Telegram's 4096 char limit with a graceful tail
function truncate(text, max = 4000) {
  if (!text || text.length <= max) return text
  return text.slice(0, max) + '\n…(truncated)'
}

async function notifyChannel(channel, text) {
  const msg = truncate(text)
  if (!msg) return
  if (channel === 'telegram') await sendTelegram(msg).catch(e => console.error('[worker] telegram send failed:', e.message))
  if (channel === 'whatsapp') await sendWhatsApp(msg).catch(e => console.error('[worker] whatsapp send failed:', e.message))
}

// Maps job type to the agent responsible — used for outcome recording
const JOB_AGENT = {
  morning_brief: 'system',
  note:          'system',
  task:          'system',
  concierge:     'concierge',
}

// Per-job-type execution timeouts (ms)
const JOB_TIMEOUTS = {
  morning_brief: 120_000,
  note:            5_000,
  task:            5_000,
  concierge:     240_000,
}

async function executeJob(job) {
  const input   = JSON.parse(job.input_json || '{}')
  const message = input.message || ''
  const config  = loadConfig()
  const agentCtx = createAgentContext({ userIntent: message, channel: job.channel })

  // Budget check before any Claude call
  const budget = getTodayTokens()
  if (budget.total_used >= getEffectiveBudgetLimit()) {
    throw new Error('Daily token budget exhausted')
  }

  switch (job.type) {
    case 'morning_brief': {
      const today = new Date().toISOString().slice(0, 10)
      try {
        const cached = getPreference('system', 'morning_brief_cache')
        if (cached) {
          const d = JSON.parse(cached)
          if (d.date === today && d.brief) return d.brief
        }
      } catch { /* fall through to assembly */ }

      // No cache — assemble inline
      const { getTodayEvents, getRecentEmails } = await import('../tools/work-secretary.js')

      const [events, emails] = await Promise.all([
        getTodayEvents().catch(() => []),
        getRecentEmails(5).catch(() => []),
      ])
      const fmtCal = iso => { try { return new Date(iso).toLocaleString('en-GB', { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', hour12:false }) } catch { return iso } }
      const calText   = events.length
        ? events.map(e => `- ${e.start ? fmtCal(e.start) : ''}: ${e.title}${e.location ? ` @ ${e.location}` : ''}`).join('\n')
        : 'Clear day.'
      const emailText = emails.length
        ? emails.slice(0, 3).map(e => `- ${e.from}: ${e.subject}`).join('\n')
        : 'Inbox clear.'

      const brief = `${calText}\n\n${emailText}`
      setPreference('system', 'morning_brief_cache', JSON.stringify({ date: today, brief }))
      return brief
    }

    case 'note': {
      const { appendToJournal, appendAphorism } = await import('../tools/journal.js')
      const text = message.replace(/^(note|journal|aphorism):\s*/i, '').trim()
      if (/^aphorism:/i.test(message)) return appendAphorism(text)
      return appendToJournal(text)
    }

    case 'task': {
      const { createTask } = await import('../tools/work-secretary.js')
      const title = message.replace(/^task:\s*/i, '').trim() || message
      const result = await createTask({ title })
      return `Task created: "${result.title}"${result.due ? ` due ${result.due.slice(0, 10)}` : ''}`
    }

    case 'concierge':
    default: {
      const { runConcierge } = await import('./concierge.js')
      return runConcierge(message, { channel: job.channel, suppressSend: true })
    }
  }
}

// Errors that will never succeed on retry — fail immediately and explain
const PERM_ERROR_PATTERNS = ['invalid_grant', 'invalid_client', 'access_denied']
const isPermError = (msg) => PERM_ERROR_PATTERNS.some(p => msg?.includes(p))

function permErrorMessage(errorMsg, jobType) {
  if (/invalid_grant|invalid_client/.test(errorMsg)) {
    return `⚠️ Google connection needs re-authorisation (${jobType} unavailable).\n` +
      `Run: node scripts/setup-google.js on the Mac Mini.\n` +
      `Or visit: https://your-machine.your-tailnet.ts.net → System tab.`
  }
  return `⚠️ Permanent error on ${jobType}: ${errorMsg}`
}

let _running = 0

async function processTick(maxConcurrent) {
  // Recover stalled jobs from previous crashes (runs every tick but is cheap)
  queue.recoverStalled(5)
  queue.failStalled(5)

  while (_running < maxConcurrent) {
    const job = queue.claim()
    if (!job) break
    _running++

    // Fire-and-forget: each job runs independently
    ;(async () => {
      const timeout = JOB_TIMEOUTS[job.type] ?? 180_000
      console.log(`[worker] start job #${job.id} type=${job.type} channel=${job.channel}`)
      try {
        const result = await Promise.race([
          executeJob(job),
          new Promise((_, rej) => setTimeout(() => rej(new Error(`job timeout (${timeout / 1000}s)`)), timeout)),
        ])
        queue.complete(job.id, result)
        recordOutcome(JOB_AGENT[job.type] ?? job.type, job.type, true)
        logEvent('worker', job.type, `job #${job.id} done`, job.input_json)
        await notifyChannel(job.channel, String(result ?? ''))
      } catch (e) {
        console.error(`[worker] job #${job.id} failed: ${e.message}`)
        recordOutcome(JOB_AGENT[job.type] ?? job.type, job.type, false)
        if (isPermError(e.message)) {
          // Permanent error — skip retries, notify once with actionable message
          queue.failImmediate(job.id, e.message)
          logEvent('worker', 'job_error', `job #${job.id}: permanent error: ${e.message}`, job.type)
          await notifyChannel(job.channel, permErrorMessage(e.message, job.type)).catch(() => {})
        } else {
          queue.fail(job.id, e.message)
          logEvent('worker', 'job_error', `job #${job.id}: ${e.message}`, job.type)
        }
      }
    })()
      .catch(e => console.error(`[worker] uncaught in job #${job.id}:`, e.message))
      .finally(() => { _running-- })
  }
}

// Notify the user about newly-failed jobs — exactly once per failure via notified flag
async function notifyFailures() {
  try {
    const { default: db } = await import('../memory/db.js')
    const failedJobs = db.prepare(
      `SELECT * FROM jobs WHERE status='failed' AND notified=0`
    ).all()
    for (const job of failedJobs) {
      // Mark notified before sending — prevents duplicate on crash/retry
      db.prepare(`UPDATE jobs SET notified=1 WHERE id=?`).run(job.id)
      const input = JSON.parse(job.input_json || '{}')
      const msg = `⚠️ Job failed after ${job.retries} retries: ${job.type}\n"${(input.message || '').slice(0, 80)}"\nError: ${job.error}`
      await notifyChannel(job.channel, msg).catch(() => {})
    }
  } catch { /* non-fatal */ }
}

/**
 * Start the worker polling loop.
 * @returns {function} stop — call to halt the worker
 */
export function startWorker(config) {
  const maxConcurrent = config?.job_queue?.max_concurrent ?? 3
  const pollMs        = config?.job_queue?.poll_ms        ?? 500

  // Startup: recover stalled jobs and purge old ones
  queue.recoverStalled(5)
  queue.failStalled(5)
  queue.purgeOld(1)
  console.log(`[worker] started — max_concurrent=${maxConcurrent}, poll=${pollMs}ms`)

  const interval = setInterval(async () => {
    try {
      await processTick(maxConcurrent)
      await notifyFailures()
    } catch (e) {
      console.error('[worker] tick error:', e.message)
    }
  }, pollMs)

  return () => {
    clearInterval(interval)
    console.log('[worker] stopped')
  }
}
