import db from '../memory/db.js'

export function getLatestWhoop() {
  return db.prepare(`SELECT * FROM whoop_history ORDER BY date DESC LIMIT 1`).get()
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
