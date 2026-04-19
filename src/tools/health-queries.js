import db from '../memory/db.js'

export function getLatestWhoop() {
  return db.prepare(`SELECT *, created_at as synced_at FROM whoop_history ORDER BY date DESC LIMIT 1`).get()
}

export function getLatestOura() {
  return db.prepare(`SELECT * FROM oura_history ORDER BY date DESC LIMIT 1`).get()
}

export function getOuraTrend(days = 7) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  return db.prepare(`
    SELECT date,
      ROUND(readiness_score, 0) as readiness,
      ROUND(hrv_rmssd, 1)       as hrv,
      ROUND(resting_hr, 1)      as rhr,
      ROUND(sleep_score, 0)     as sleep,
      ROUND(spo2_avg, 1)        as spo2
    FROM oura_history WHERE date >= ? ORDER BY date ASC
  `).all(since)
}

/**
 * Harmonise HRV from Whoop and Oura by calendar date.
 * Returns averaged reading where both exist, flags divergence >10ms.
 * Different measurement windows (Whoop: last 5min sleep, Oura: overnight avg)
 * explain normal divergence up to ~10ms.
 */
export function getHarmonisedHRV(days = 7) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const whoop = db.prepare(`SELECT date, ROUND(hrv_rmssd,1) as whoop_hrv FROM whoop_history WHERE date >= ? ORDER BY date ASC`).all(since)
  const oura  = db.prepare(`SELECT date, ROUND(hrv_rmssd,1) as oura_hrv  FROM oura_history  WHERE date >= ? ORDER BY date ASC`).all(since)
  const ouraMap = Object.fromEntries(oura.map(r => [r.date, r.oura_hrv]))
  return whoop.map(w => {
    const ouraHrv = ouraMap[w.date] ?? null
    const both    = w.whoop_hrv != null && ouraHrv != null
    const avgHrv  = both ? Math.round(((w.whoop_hrv + ouraHrv) / 2) * 10) / 10 : (w.whoop_hrv ?? ouraHrv)
    return { date: w.date, whoop_hrv: w.whoop_hrv, oura_hrv: ouraHrv, avg_hrv: avgHrv, divergent: both && Math.abs(w.whoop_hrv - ouraHrv) > 10 }
  })
}

export function getWhoopTrend(days = 7) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  return db.prepare(`
    SELECT date,
      ROUND(recovery_score, 0) as recovery,
      ROUND(hrv_rmssd, 1)      as hrv,
      ROUND(resting_hr, 1)     as rhr,
      ROUND(strain, 1)         as strain,
      ROUND(sleep_performance, 0) as sleep
    FROM whoop_history WHERE date >= ? ORDER BY date ASC
  `).all(since)
}

export function getWhoopStats(days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  return db.prepare(`
    SELECT
      COUNT(*)                          as days,
      ROUND(AVG(recovery_score), 1)    as avg_recovery,
      ROUND(AVG(hrv_rmssd), 1)         as avg_hrv,
      ROUND(MIN(hrv_rmssd), 1)         as min_hrv,
      ROUND(MAX(hrv_rmssd), 1)         as max_hrv,
      ROUND(AVG(resting_hr), 1)        as avg_rhr,
      ROUND(AVG(strain), 1)            as avg_strain,
      ROUND(AVG(sleep_performance), 1) as avg_sleep
    FROM whoop_history WHERE date >= ?
  `).get(since)
}

export function getLatestWeight() {
  return db.prepare(`SELECT * FROM withings_history ORDER BY date DESC LIMIT 1`).get()
}

export function getWeightTrend(days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  return db.prepare(`
    SELECT date,
      ROUND(weight_kg, 1)      as weight_kg,
      ROUND(fat_percent, 1)    as fat_pct,
      ROUND(muscle_mass_kg, 1) as muscle_kg
    FROM withings_history
    WHERE date >= ? AND weight_kg IS NOT NULL
    ORDER BY date ASC
  `).all(since)
}

export function getWeightStats(days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  return db.prepare(`
    SELECT
      COUNT(*)                        as measurements,
      ROUND(MIN(weight_kg), 1)        as min_weight,
      ROUND(MAX(weight_kg), 1)        as max_weight,
      ROUND(AVG(weight_kg), 1)        as avg_weight,
      ROUND(AVG(fat_percent), 1)      as avg_fat_pct,
      ROUND(AVG(muscle_mass_kg), 1)   as avg_muscle_kg,
      (SELECT ROUND(weight_kg,1) FROM withings_history
       WHERE date >= ? AND weight_kg IS NOT NULL
       ORDER BY date ASC LIMIT 1)     as start_weight,
      (SELECT ROUND(weight_kg,1) FROM withings_history
       WHERE weight_kg IS NOT NULL
       ORDER BY date DESC LIMIT 1)    as end_weight
    FROM withings_history WHERE date >= ? AND weight_kg IS NOT NULL
  `).get(since, since, since)
}
