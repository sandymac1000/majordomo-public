/**
 * oura.js — Oura Ring API v2 client
 *
 * Uses a Personal Access Token (PAT) — no OAuth needed.
 * Set OURA_API_KEY in .env.
 *
 * Fetches: daily_readiness, daily_sleep, sleep sessions (HRV/RHR/breath/stages), daily_spo2.
 * Stores into oura_history table keyed by calendar date.
 */

import db from '../memory/db.js'

const BASE = 'https://api.ouraring.com/v2/usercollection'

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

async function ourFetch(path, params) {
  const key = process.env.OURA_API_KEY
  if (!key) throw new Error('OURA_API_KEY not set')
  const url = `${BASE}/${path}?${new URLSearchParams(params)}`
  const r = await fetch(url, { headers: { Authorization: `Bearer ${key}` } })
  if (!r.ok) throw new Error(`Oura API ${path}: HTTP ${r.status}`)
  return r.json()
}

const insertOura = db.prepare(`
  INSERT INTO oura_history
    (date, readiness_score, hrv_rmssd, resting_hr, spo2_avg,
     sleep_score, sleep_efficiency, deep_sleep_min, rem_sleep_min, breath_avg, raw_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(date) DO UPDATE SET
    readiness_score  = excluded.readiness_score,
    hrv_rmssd        = COALESCE(excluded.hrv_rmssd,        hrv_rmssd),
    resting_hr       = COALESCE(excluded.resting_hr,       resting_hr),
    spo2_avg         = COALESCE(excluded.spo2_avg,         spo2_avg),
    sleep_score      = COALESCE(excluded.sleep_score,      sleep_score),
    sleep_efficiency = COALESCE(excluded.sleep_efficiency, sleep_efficiency),
    deep_sleep_min   = COALESCE(excluded.deep_sleep_min,   deep_sleep_min),
    rem_sleep_min    = COALESCE(excluded.rem_sleep_min,    rem_sleep_min),
    breath_avg       = COALESCE(excluded.breath_avg,       breath_avg),
    raw_json         = excluded.raw_json
`)

export async function syncOura() {
  if (!process.env.OURA_API_KEY) {
    console.log('Oura: OURA_API_KEY not set — skipping')
    return
  }

  const latest   = db.prepare(`SELECT MAX(date) as d FROM oura_history`).get()?.d
  const startDate = latest ? dayAfter(latest) : sixMonthsAgo()
  const endDate   = new Date().toISOString().slice(0, 10)

  if (startDate > endDate) { console.log('Oura: up to date'); return }

  console.log(`Oura: syncing from ${startDate}…`)

  const params = { start_date: startDate, end_date: endDate }

  const [readiness, dailySleep, sleep, spo2] = await Promise.allSettled([
    ourFetch('daily_readiness', params),
    ourFetch('daily_sleep',     params),
    ourFetch('sleep',           params),
    ourFetch('daily_spo2',      params),
  ])

  // Index by date
  const readinessMap = {}
  if (readiness.status === 'fulfilled') {
    for (const r of readiness.value?.data || []) readinessMap[r.day] = r
  }

  const sleepScoreMap = {}
  if (dailySleep.status === 'fulfilled') {
    for (const s of dailySleep.value?.data || []) sleepScoreMap[s.day] = s
  }

  // Sleep sessions — pick the longest session per night (the main sleep)
  const sessionMap = {}
  if (sleep.status === 'fulfilled') {
    for (const s of sleep.value?.data || []) {
      if (s.type !== 'long_sleep') continue  // skip naps
      const day = s.day
      // Keep longest session
      if (!sessionMap[day] || (s.total_sleep_duration || 0) > (sessionMap[day].total_sleep_duration || 0)) {
        sessionMap[day] = s
      }
    }
  }

  const spo2Map = {}
  if (spo2.status === 'fulfilled') {
    for (const s of spo2.value?.data || []) spo2Map[s.day] = s
  }

  // Collect all dates seen across all sources
  const allDates = new Set([
    ...Object.keys(readinessMap),
    ...Object.keys(sleepScoreMap),
    ...Object.keys(sessionMap),
    ...Object.keys(spo2Map),
  ])

  let saved = 0
  for (const date of allDates) {
    const r   = readinessMap[date]
    const ds  = sleepScoreMap[date]
    const ses = sessionMap[date]
    const sp  = spo2Map[date]

    // Sleep efficiency: Oura returns 0-1 proportion, convert to percent
    const effRaw = ds?.contributors?.efficiency ?? ses?.efficiency
    const sleepEff = effRaw != null ? (effRaw <= 1 ? Math.round(effRaw * 100) : effRaw) : null

    insertOura.run(
      date,
      r?.score                            ?? null,
      ses?.average_hrv                    ?? null,
      ses?.lowest_heart_rate              ?? null,  // overnight low HR ≈ resting
      sp?.spo2_percentage?.average        ?? null,
      ds?.score                           ?? null,
      sleepEff,
      ses?.deep_sleep_duration != null    ? Math.round(ses.deep_sleep_duration / 60) : null,
      ses?.rem_sleep_duration  != null    ? Math.round(ses.rem_sleep_duration  / 60) : null,
      ses?.average_breath                 ?? null,
      JSON.stringify({ readiness: r, daily_sleep: ds, session: ses, spo2: sp }),
    )
    saved++
  }

  console.log(`Oura: +${saved} records (${startDate} → ${endDate})`)
}
