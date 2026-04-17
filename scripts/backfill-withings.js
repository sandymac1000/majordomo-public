#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import Database from 'better-sqlite3'
import 'dotenv/config'

const TOKEN_PATH = join(homedir(), '.majordomo', 'withings-token.json')
const DB_PATH = join(homedir(), 'dev', 'majordomo', 'majordomo.sqlite')

const db = new Database(DB_PATH)

db.exec(`
  CREATE TABLE IF NOT EXISTS withings_history (
    date TEXT UNIQUE NOT NULL,
    weight_kg REAL,
    fat_percent REAL,
    fat_mass_kg REAL,
    muscle_mass_kg REAL,
    hydration_kg REAL,
    bone_mass_kg REAL,
    created_at TEXT DEFAULT (datetime('now'))
  )
`)

async function refreshToken(token) {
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
  if (data.status !== 0) throw new Error('Withings refresh failed: ' + JSON.stringify(data))
  const fresh = { ...data.body, created_at: Math.floor(Date.now() / 1000) }
  writeFileSync(TOKEN_PATH, JSON.stringify(fresh, null, 2))
  return fresh
}

async function fetchMeasurements(token, startDate) {
  const body = new URLSearchParams({
    action: 'getmeas',
    meastype: '1,6,8,76,77,88',
    category: '1',
    startdate: Math.floor(new Date(startDate).getTime() / 1000),
  })
  const r = await fetch('https://wbsapi.withings.net/measure', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Bearer ${token.access_token}`
    },
    body
  })
  const data = await r.json()
  if (data.status !== 0) throw new Error('Withings error: ' + JSON.stringify(data))
  return data.body?.measuregrps || []
}

const insert = db.prepare(`
  INSERT OR IGNORE INTO withings_history
  (date, weight_kg, fat_percent, fat_mass_kg, muscle_mass_kg, hydration_kg, bone_mass_kg)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`)

async function main() {
  let token = JSON.parse(readFileSync(TOKEN_PATH))
  token = await refreshToken(token)

  const sixMonthsAgo = new Date()
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6)
  const start = sixMonthsAgo.toISOString()

  console.log(`Backfilling Withings data from ${start.slice(0, 10)} to today...`)

  const groups = await fetchMeasurements(token, start)
  console.log(`  Fetched ${groups.length} measurement groups`)

  let saved = 0
  for (const grp of groups) {
    const date = new Date(grp.date * 1000).toISOString().slice(0, 10)
    const m = {}
    for (const measure of grp.measures) {
      const value = measure.value * Math.pow(10, measure.unit)
      if (measure.type === 1)  m.weight_kg     = parseFloat(value.toFixed(2))
      if (measure.type === 6)  m.fat_percent    = parseFloat(value.toFixed(1))
      if (measure.type === 8)  m.fat_mass_kg    = parseFloat(value.toFixed(2))
      if (measure.type === 76) m.muscle_mass_kg = parseFloat(value.toFixed(2))
      if (measure.type === 77) m.hydration_kg   = parseFloat(value.toFixed(2))
      if (measure.type === 88) m.bone_mass_kg   = parseFloat(value.toFixed(2))
    }
    if (!m.weight_kg) continue
    const result = insert.run(
      date,
      m.weight_kg     ?? null,
      m.fat_percent   ?? null,
      m.fat_mass_kg   ?? null,
      m.muscle_mass_kg ?? null,
      m.hydration_kg  ?? null,
      m.bone_mass_kg  ?? null,
    )
    if (result.changes) saved++
  }

  console.log(`Done. Saved ${saved} new records to withings_history.`)

  const stats = db.prepare(`
    SELECT
      COUNT(*) as days,
      ROUND(AVG(weight_kg), 2) as avg_weight,
      ROUND(MIN(weight_kg), 2) as min_weight,
      ROUND(MAX(weight_kg), 2) as max_weight,
      ROUND(AVG(fat_percent), 1) as avg_fat_pct,
      ROUND(AVG(muscle_mass_kg), 2) as avg_muscle
    FROM withings_history
  `).get()

  console.log('\n6-month baseline:')
  console.log(`  Days:        ${stats.days}`)
  console.log(`  Avg weight:  ${stats.avg_weight}kg`)
  console.log(`  Range:       ${stats.min_weight}–${stats.max_weight}kg`)
  if (stats.avg_fat_pct)  console.log(`  Avg fat:     ${stats.avg_fat_pct}%`)
  if (stats.avg_muscle)   console.log(`  Avg muscle:  ${stats.avg_muscle}kg`)
}

main().catch(e => { console.error(e.message); process.exit(1) })
