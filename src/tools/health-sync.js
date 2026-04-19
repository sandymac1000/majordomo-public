import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import db from '../memory/db.js'
import { syncOura } from './oura.js'

const WHOOP_TOKEN    = join(homedir(), '.majordomo', 'whoop-token.json')
const WITHINGS_TOKEN = join(homedir(), '.majordomo', 'withings-token.json')

// --- Token helpers ---

async function refreshWhoop(token) {
  const r = await fetch('https://api.prod.whoop.com/oauth/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: process.env.WHOOP_CLIENT_ID,
      client_secret: process.env.WHOOP_CLIENT_SECRET,
      scope: 'offline',
    })
  })
  const fresh = await r.json()
  if (fresh.error) throw new Error('Whoop refresh: ' + fresh.error_description)
  fresh.created_at = Date.now()
  writeFileSync(WHOOP_TOKEN, JSON.stringify(fresh, null, 2))
  return fresh
}

async function refreshWithings(token) {
  const r = await fetch('https://wbsapi.withings.net/v2/oauth2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      action: 'requesttoken',
      grant_type: 'refresh_token',
      client_id: process.env.WITHINGS_CLIENT_ID,
      client_secret: process.env.WITHINGS_CLIENT_SECRET,
      refresh_token: token.refresh_token,
    })
  })
  const data = await r.json()
  if (data.status !== 0) throw new Error('Withings refresh: ' + JSON.stringify(data))
  const fresh = { ...data.body, created_at: Math.floor(Date.now() / 1000) }
  writeFileSync(WITHINGS_TOKEN, JSON.stringify(fresh, null, 2))
  return fresh
}

function getWhoopToken() {
  const t = JSON.parse(readFileSync(WHOOP_TOKEN))
  const expiresAt = (t.created_at > 1e12 ? t.created_at : t.created_at * 1000) + t.expires_in * 1000
  return Date.now() < expiresAt - 60000 ? Promise.resolve(t) : refreshWhoop(t)
}

function getWithingsToken() {
  const t = JSON.parse(readFileSync(WITHINGS_TOKEN))
  const expiresAt = (t.created_at > 1e12 ? t.created_at : t.created_at * 1000) + (t.expires_in ?? 3600) * 1000
  return Date.now() < expiresAt - 60000 ? Promise.resolve(t) : refreshWithings(t)
}

// --- Date helpers ---

function sixMonthsAgo() {
  const d = new Date()
  d.setMonth(d.getMonth() - 6)
  return d.toISOString().slice(0, 10)
}

function dayAfter(dateStr) {
  const d = new Date(dateStr)
  d.setDate(d.getDate() + 1)
  return d.toISOString().slice(0, 10)
}

// --- Whoop sync ---

const insertWhoop = db.prepare(`
  INSERT OR IGNORE INTO whoop_history
  (date, recovery_score, hrv_rmssd, resting_hr, sleep_performance, sleep_efficiency, strain, spo2_percent, raw_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`)

async function syncWhoop() {
  const latest = db.prepare(`SELECT MAX(date) as d FROM whoop_history`).get()?.d
  const start  = latest ? dayAfter(latest) : sixMonthsAgo()
  const today  = new Date().toISOString().slice(0, 10)

  if (start > today) { console.log('Whoop: up to date'); return }

  console.log(`Whoop: syncing from ${start}...`)
  const token = await getWhoopToken()

  async function fetchAll(endpoint) {
    const records = []
    let nextToken = null
    do {
      const url = nextToken ? `${endpoint}&nextToken=${nextToken}` : endpoint
      const r = await fetch(`https://api.prod.whoop.com/developer/${url}`, {
        headers: { Authorization: `Bearer ${token.access_token}` }
      })
      const d = await r.json()
      if (d.records) records.push(...d.records)
      nextToken = d.next_token ?? null
      await new Promise(r => setTimeout(r, 150))
    } while (nextToken)
    return records
  }

  const startISO = new Date(start).toISOString()
  const [recoveries, sleeps, cycles] = await Promise.all([
    fetchAll(`v2/recovery?limit=25&start=${startISO}`),
    fetchAll(`v2/activity/sleep?limit=25&start=${startISO}`),
    fetchAll(`v2/cycle?limit=25&start=${startISO}`),
  ])

  // Key by end date: sleep starts night before, recovery scored on morning after wake-up
  const sleepByDate = Object.fromEntries(sleeps.map(s => [s.end?.slice(0, 10) ?? s.start?.slice(0, 10), s]).filter(([k]) => k))
  const cycleByDate = Object.fromEntries(cycles.map(c => [c.start?.slice(0, 10), c]).filter(([k]) => k))

  let saved = 0
  for (const rec of recoveries) {
    const date = rec.created_at?.slice(0, 10)
    if (!date) continue
    const s = sleepByDate[date]?.score
    const c = cycleByDate[date]?.score
    const r = rec.score
    const result = insertWhoop.run(
      date,
      r?.recovery_score ?? null,
      r?.hrv_rmssd_milli ?? null,
      r?.resting_heart_rate ?? null,
      s?.sleep_performance_percentage ?? null,
      s?.sleep_efficiency_percentage ?? null,
      c?.strain ?? null,
      r?.spo2_percentage ?? null,
      JSON.stringify({ recovery: rec, sleep: sleepByDate[date], cycle: cycleByDate[date] })
    )
    if (result.changes) saved++
  }
  console.log(`Whoop: +${saved} new records`)
}

// --- Withings sync ---

const insertWithings = db.prepare(`
  INSERT OR IGNORE INTO withings_history
  (date, weight_kg, fat_percent, fat_mass_kg, muscle_mass_kg, hydration_kg, bone_mass_kg)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`)

async function syncWithings() {
  const latest = db.prepare(`SELECT MAX(date) as d FROM withings_history`).get()?.d
  const start  = latest ? dayAfter(latest) : sixMonthsAgo()
  const today  = new Date().toISOString().slice(0, 10)

  if (start > today) { console.log('Withings: up to date'); return }

  console.log(`Withings: syncing from ${start}...`)
  const token = await getWithingsToken()

  const r = await fetch('https://wbsapi.withings.net/measure', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Bearer ${token.access_token}`
    },
    body: new URLSearchParams({
      action: 'getmeas',
      meastype: '1,6,8,76,77,88',
      category: '1',
      startdate: Math.floor(new Date(start).getTime() / 1000),
    })
  })
  const data = await r.json()
  if (data.status !== 0) throw new Error('Withings API: ' + JSON.stringify(data))

  let saved = 0
  for (const grp of data.body?.measuregrps || []) {
    const date = new Date(grp.date * 1000).toISOString().slice(0, 10)
    const m = {}
    for (const measure of grp.measures) {
      const value = measure.value * Math.pow(10, measure.unit)
      if (measure.type === 1)  m.weight_kg      = parseFloat(value.toFixed(2))
      if (measure.type === 6)  m.fat_percent     = parseFloat(value.toFixed(1))
      if (measure.type === 8)  m.fat_mass_kg     = parseFloat(value.toFixed(2))
      if (measure.type === 76) m.muscle_mass_kg  = parseFloat(value.toFixed(2))
      if (measure.type === 77) m.hydration_kg    = parseFloat(value.toFixed(2))
      if (measure.type === 88) m.bone_mass_kg    = parseFloat(value.toFixed(2))
    }
    if (!m.weight_kg) continue
    const result = insertWithings.run(
      date,
      m.weight_kg      ?? null,
      m.fat_percent    ?? null,
      m.fat_mass_kg    ?? null,
      m.muscle_mass_kg ?? null,
      m.hydration_kg   ?? null,
      m.bone_mass_kg   ?? null,
    )
    if (result.changes) saved++
  }
  console.log(`Withings: +${saved} new records`)
}

// --- Entry point ---

export async function syncHealth() {
  await Promise.allSettled([
    syncWhoop().catch(e => console.error('Whoop sync error:', e.message)),
    syncWithings().catch(e => console.error('Withings sync error:', e.message)),
    syncOura().catch(e => console.error('Oura sync error:', e.message)),
  ])
}
