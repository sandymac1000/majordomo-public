#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import Database from 'better-sqlite3'
import 'dotenv/config'

const TOKEN_PATH = join(homedir(), '.majordomo', 'whoop-token.json')
const DB_PATH = join(homedir(), 'dev', 'majordomo', 'majordomo.sqlite')

const db = new Database(DB_PATH)

db.exec(`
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
  )
`)

async function refreshToken(token) {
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
  fresh.created_at = Date.now()
  writeFileSync(TOKEN_PATH, JSON.stringify(fresh, null, 2))
  return fresh
}

async function whoopGet(path, token) {
  const r = await fetch(`https://api.prod.whoop.com/developer/${path}`, {
    headers: { Authorization: `Bearer ${token.access_token}` }
  })
  return r.json()
}

const insert = db.prepare(`
  INSERT OR IGNORE INTO whoop_history
  (date, recovery_score, hrv_rmssd, resting_hr, sleep_performance, sleep_efficiency, strain, raw_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`)

async function fetchAll(endpoint, token) {
  const records = []
  let nextToken = null
  do {
    const url = nextToken ? `${endpoint}&nextToken=${nextToken}` : endpoint
    const d = await whoopGet(url, token)
    if (d.records) records.push(...d.records)
    nextToken = d.next_token ?? null
    process.stdout.write(`\r  Fetched ${records.length} records...`)
    await new Promise(r => setTimeout(r, 200))
  } while (nextToken)
  console.log()
  return records
}

async function main() {
  let token = JSON.parse(readFileSync(TOKEN_PATH))
  token = await refreshToken(token)

  const sixMonthsAgo = new Date()
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6)
  const start = sixMonthsAgo.toISOString()

  console.log(`Backfilling Whoop data from ${start.slice(0, 10)} to today...`)

  console.log('Fetching recovery...')
  const recoveries = await fetchAll(`v2/recovery?limit=25&start=${start}`, token)

  console.log('Fetching sleep...')
  const sleeps = await fetchAll(`v2/activity/sleep?limit=25&start=${start}`, token)

  console.log('Fetching cycles...')
  const cycles = await fetchAll(`v2/cycle?limit=25&start=${start}`, token)

  const sleepByDate = Object.fromEntries(sleeps.map(s => [s.start?.slice(0, 10), s]).filter(([k]) => k))
  const cycleByDate = Object.fromEntries(cycles.map(c => [c.start?.slice(0, 10), c]).filter(([k]) => k))

  let saved = 0
  for (const rec of recoveries) {
    const date = rec.created_at?.slice(0, 10)
    if (!date) continue
    const sleep = sleepByDate[date]
    const cycle = cycleByDate[date]
    const r = rec.score
    const s = sleep?.score
    const c = cycle?.score
    const result = insert.run(
      date,
      r?.recovery_score ?? null,
      r?.hrv_rmssd_milli ?? null,
      r?.resting_heart_rate ?? null,
      s?.sleep_performance_percentage ?? null,
      s?.sleep_efficiency_percentage ?? null,
      c?.strain ?? null,
      JSON.stringify({ recovery: rec, sleep, cycle })
    )
    if (result.changes) saved++
  }

  console.log(`\nDone. Saved ${saved} new records to whoop_history.`)

  const stats = db.prepare(`
    SELECT
      COUNT(*) as days,
      ROUND(AVG(recovery_score),1) as avg_recovery,
      ROUND(AVG(hrv_rmssd),1) as avg_hrv,
      ROUND(AVG(resting_hr),1) as avg_rhr,
      ROUND(AVG(strain),1) as avg_strain
    FROM whoop_history
  `).get()

  console.log('\n6-month baseline:')
  console.log(`  Days:         ${stats.days}`)
  console.log(`  Avg recovery: ${stats.avg_recovery}%`)
  console.log(`  Avg HRV:      ${stats.avg_hrv}ms`)
  console.log(`  Avg RHR:      ${stats.avg_rhr}bpm`)
  console.log(`  Avg strain:   ${stats.avg_strain}`)
}

main().catch(e => { console.error(e.message); process.exit(1) })
