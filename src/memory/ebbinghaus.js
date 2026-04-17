/**
 * ebbinghaus.js — Naive Ebbinghaus forgetting curve for agent memory
 *
 * MODEL:
 *   retention(t, S) = e^(-t/S)
 *
 *   t = days since last access (real-valued)
 *   S = stability — starts at 1.0, grows with each reinforcement
 *
 * REINFORCEMENT:
 *   S_new = S * (1 + k / sqrt(n))    where k=0.3, n=access_count
 *
 *   Early reinforcements grow stability fast (high impact when n is small).
 *   Later ones have diminishing returns — mirrors real memory consolidation.
 *
 * THRESHOLDS:
 *   retention >= 0.10 → active (shown in full)
 *   retention >= 0.05 → fading (shown as summary, flagged)
 *   retention <  0.05 → archive (move to events log, remove from active)
 *
 * EXPECTED BEHAVIOUR:
 *   A memory accessed daily (n grows) will have S≈2-3 after a week,
 *   meaning it takes 2-3 days of no access before it starts to fade.
 *   A one-off observation (n=1, S=1) fades to 50% retention after ~0.7 days.
 *
 * NOVEL APPLICATION:
 *   Standard LLM agent memory is a flat KV store — no temporal weighting.
 *   This module applies a biologically-plausible forgetting model so that:
 *   - Frequently-relevant facts stay strong (HRV baseline, current rehab phase)
 *   - Stale one-off observations fade naturally (single anomalous reading)
 *   - Context window stays clean without explicit memory management
 *   This is the foundation for the arXiv paper on Ebbinghaus agent memory.
 */

export const ACTIVE_THRESHOLD  = 0.10
export const FADING_THRESHOLD  = 0.05
export const STABILITY_GROWTH  = 0.3   // k in S_new = S * (1 + k/sqrt(n))

// --- Core functions ---

/**
 * Calculate current retention for a memory.
 * @param {string} lastAccessedISO — ISO datetime string
 * @param {number} stability       — current stability score (default 1.0)
 */
export function retention(lastAccessedISO, stability = 1.0) {
  if (!lastAccessedISO) return 0
  const days = (Date.now() - new Date(lastAccessedISO).getTime()) / 86400000
  return Math.exp(-days / Math.max(stability, 0.01))
}

/**
 * Calculate new stability after a reinforcement event.
 * @param {number} currentStability
 * @param {number} accessCount — number of previous accesses (before this one)
 */
export function reinforce(currentStability, accessCount) {
  return currentStability * (1 + STABILITY_GROWTH / Math.sqrt(Math.max(accessCount, 1)))
}

/**
 * Score a memory row from the database.
 * Expects: { last_accessed, stability, access_count, updated_at }
 */
export function scoreMemory(row) {
  const lastSeen = row.last_accessed || row.updated_at
  const r = retention(lastSeen, row.stability || 1.0)
  return {
    ...row,
    retention:   r,
    status:      r >= ACTIVE_THRESHOLD ? 'active'
               : r >= FADING_THRESHOLD ? 'fading'
               : 'archive',
  }
}

/**
 * Score and partition an array of memory rows.
 * Returns { active, fading, toArchive } — sorted by retention descending within each group.
 */
export function partitionMemories(rows) {
  const scored = rows.map(scoreMemory).sort((a, b) => b.retention - a.retention)
  return {
    active:    scored.filter(m => m.status === 'active'),
    fading:    scored.filter(m => m.status === 'fading'),
    toArchive: scored.filter(m => m.status === 'archive'),
  }
}

/**
 * Format a memory partition for injection into an agent system prompt.
 * Active memories shown in full with retention %, fading shown with warning.
 */
export function formatForPrompt(partition) {
  const { active, fading } = partition
  const lines = []

  if (active.length) {
    lines.push('## Memory (active)')
    for (const m of active) {
      const pct = Math.round(m.retention * 100)
      lines.push(`- **${m.key}** [${pct}%]: ${m.value}`)
    }
  }

  if (fading.length) {
    lines.push('\n## Memory (fading — verify before acting on)')
    for (const m of fading) {
      const pct = Math.round(m.retention * 100)
      lines.push(`- ${m.key} [${pct}%]: ${m.value}`)
    }
  }

  return lines.join('\n')
}

/**
 * Days until a memory reaches a given retention threshold.
 * Useful for scheduling proactive reinforcement.
 */
export function daysUntilThreshold(stability, currentRetention, targetThreshold = FADING_THRESHOLD) {
  if (currentRetention <= targetThreshold) return 0
  // retention = e^(-t/S) → t = -S * ln(threshold)
  return -stability * Math.log(targetThreshold)
}

/**
 * Estimate how many times a memory needs reinforcing to survive N days at threshold.
 * Useful for understanding how "important" a memory needs to be to stay active.
 */
export function reinforcementsForDuration(targetDays, threshold = ACTIVE_THRESHOLD) {
  // We want: e^(-targetDays/S) >= threshold
  // S >= -targetDays / ln(threshold)
  const requiredStability = -targetDays / Math.log(threshold)
  // S after n reinforcements starting from 1.0:
  // Approximate: S_n ≈ 1 * (1.3)^n for large n — simplification
  // More precisely: iterate
  let S = 1.0
  let n = 0
  while (S < requiredStability && n < 100) {
    S = reinforce(S, n + 1)
    n++
  }
  return n
}
