import { readFileSync, statSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { getTodayTokens } from '../memory/db.js'
import db from '../memory/db.js'

const CONFIG = join(homedir(), '.majordomo')
const root = join(homedir(), 'dev', 'majordomo')

const check = (label, fn) => {
  try { return { label, ...fn() } }
  catch (e) { return { label, status: 'red', detail: e.message } }
}

const tokenAge = (tokenFile) => {
  try {
    const t = JSON.parse(readFileSync(join(CONFIG, tokenFile)))
    if (t.expires_in && t.created_at) {
      const createdMs = t.created_at > 1e12 ? t.created_at : t.created_at * 1000
      const expiresAt = createdMs + (t.expires_in * 1000)
      const mins = (expiresAt - Date.now()) / 60000
      return mins > 5
        ? { status: 'green', detail: `expires in ${Math.round(mins)}m` }
        : { status: 'red', detail: 'token expired' }
    }
    if (!t.expiry_date) return { status: 'amber', detail: 'no expiry field' }
    const mins = (t.expiry_date - Date.now()) / 60000
    return mins > 5
      ? { status: 'green', detail: `expires in ${Math.round(mins)}m` }
      : { status: 'red', detail: 'token expired' }
  } catch { return { status: 'red', detail: 'token file missing' } }
}

export async function getStatus() {
  const results = []

  results.push(check('Obsidian API', () => ({
    status: process.env.OBSIDIAN_TOKEN ? 'green' : 'red',
    detail: process.env.OBSIDIAN_TOKEN ? 'token present' : 'OBSIDIAN_TOKEN missing'
  })))

  results.push(check('SQLite', () => {
    const stat = statSync(join(root, 'majordomo.sqlite'))
    const last = db.prepare(`SELECT created_at FROM events ORDER BY id DESC LIMIT 1`).get()
    return { status: 'green', detail: `${(stat.size / 1024).toFixed(1)}kb · last write ${last?.created_at ?? 'never'}` }
  }))

  results.push(check('Google OAuth', () => tokenAge('token.json')))
  results.push(check('Whoop',        () => tokenAge('whoop-token.json')))
  results.push(check('Withings',     () => tokenAge('withings-token.json')))

  results.push(check('WhatsApp / Twilio', () => {
    const last = db.prepare(`SELECT created_at FROM events WHERE agent_id='concierge' ORDER BY id DESC LIMIT 1`).get()
    const sid = process.env.TWILIO_ACCOUNT_SID
    return {
      status: sid ? 'green' : 'amber',
      detail: sid ? `last message: ${last?.created_at ?? 'never'}` : 'TWILIO_ACCOUNT_SID missing'
    }
  }))

  results.push(await (async () => {
    try {
      const { telegramHealthCheck } = await import('./telegram.js')
      return { label: 'Telegram Bot', ...await telegramHealthCheck() }
    } catch (e) { return { label: 'Telegram Bot', status: 'red', detail: e.message } }
  })())

  results.push(check('Morning Brief (cron)', () => {
    const last = db.prepare(`SELECT created_at FROM events WHERE type='morning_brief' ORDER BY id DESC LIMIT 1`).get()
    return { status: last ? 'green' : 'amber', detail: last ? `last sent: ${last.created_at}` : 'never sent' }
  }))

  const budget = getTodayTokens()
  const pct = Math.round(budget.total_used / budget.daily_limit * 100)
  results.push({
    label: 'Token Budget',
    status: pct > 90 ? 'red' : pct > 75 ? 'amber' : 'green',
    detail: `${budget.total_used.toLocaleString()} / ${budget.effective_limit.toLocaleString()} (${pct}%) · £${(budget.cost_gbp || 0).toFixed(2)}${budget.extensions ? ` · +${budget.extensions.toLocaleString()} extended` : ''}`
  })

  return results
}
