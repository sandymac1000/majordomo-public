import db from '../memory/db.js'

export async function healthCheckin() {
  const today = new Date().toISOString().slice(0, 10)
  const d30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)
  const d7  = new Date(Date.now() -  7 * 864e5).toISOString().slice(0, 10)

  // ── Whoop ─────────────────────────────────────────────────────────────────
  const latestWhoop = db.prepare(`
    SELECT * FROM whoop_history ORDER BY date DESC LIMIT 1
  `).get()

  const whoop7 = db.prepare(`
    SELECT 
      ROUND(AVG(recovery_score), 1) as avg_recovery,
      ROUND(AVG(hrv_rmssd), 1)     as avg_hrv,
      ROUND(AVG(resting_hr), 1)    as avg_rhr,
      ROUND(AVG(strain), 1)        as avg_strain,
      ROUND(AVG(sleep_performance),1) as avg_sleep
    FROM whoop_history WHERE date >= ?
  `).get(d7)

  const whoop30 = db.prepare(`
    SELECT 
      ROUND(AVG(recovery_score), 1) as avg_recovery,
      ROUND(AVG(hrv_rmssd), 1)     as avg_hrv,
      ROUND(AVG(resting_hr), 1)    as avg_rhr,
      ROUND(AVG(strain), 1)        as avg_strain
    FROM whoop_history WHERE date >= ?
  `).get(d30)

  const hrvTrend = db.prepare(`
    SELECT date, ROUND(hrv_rmssd, 1) as hrv, ROUND(recovery_score, 0) as recovery
    FROM whoop_history WHERE date >= ? ORDER BY date ASC
  `).all(d7)

  // ── Withings ──────────────────────────────────────────────────────────────
  const latestWeight = db.prepare(`
    SELECT * FROM withings_history ORDER BY date DESC LIMIT 1
  `).get()

  const weight30 = db.prepare(`
    SELECT 
      ROUND(MIN(weight_kg), 1) as min_weight,
      ROUND(MAX(weight_kg), 1) as max_weight,
      ROUND(AVG(weight_kg), 1) as avg_weight,
      ROUND(AVG(fat_percent), 1) as avg_fat_pct
    FROM withings_history WHERE date >= ?
  `).get(d30)

  const weightTrend = db.prepare(`
    SELECT date, ROUND(weight_kg, 1) as weight, ROUND(fat_percent, 1) as fat_pct
    FROM withings_history WHERE date >= ? AND weight_kg IS NOT NULL ORDER BY date ASC
  `).all(d30)

  return {
    as_of: today,
    whoop: {
      latest: latestWhoop ? {
        date: latestWhoop.date,
        recovery: latestWhoop.recovery_score,
        hrv: latestWhoop.hrv_rmssd,
        rhr: latestWhoop.resting_hr,
        strain: latestWhoop.strain,
        sleep: latestWhoop.sleep_performance,
      } : null,
      last_7_days: whoop7,
      last_30_days: whoop30,
      hrv_trend_7d: hrvTrend,
    },
    withings: {
      latest: latestWeight ? {
        date: latestWeight.date,
        weight_kg: latestWeight.weight_kg,
        fat_pct: latestWeight.fat_percent,
        muscle_kg: latestWeight.muscle_mass_kg,
      } : null,
      last_30_days: weight30,
      weight_trend_30d: weightTrend,
    }
  }
}
