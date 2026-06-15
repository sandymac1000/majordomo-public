#!/bin/bash
# daily-maintenance.sh — runs at midnight, keeps the system clean
cd /path/to/majordomo
export PATH="/Users/youruser/.nvm/versions/node/v22.22.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
node -e "
import('./load-env.js').then(async () => {
  const db = (await import('./src/memory/db.js')).default
  const { partitionMemories } = await import('./src/memory/ebbinghaus.js')
  const { getL1Candidates, promoteL1toL2, REFLECTION_PREFIX } = await import('./src/memory/promotion.js')

  // 1. Prune events table — keep 90 days
  const pruned = db.prepare(\`DELETE FROM events WHERE created_at < datetime('now', '-90 days')\`).run()
  console.log('Events pruned:', pruned.changes, 'rows removed')

  // 2. Ebbinghaus archive sweep — move fading memories below threshold to events log
  //    Skip reflection entries — they have their own lifecycle (promotion ladder)
  const memories = db.prepare(\`SELECT * FROM agent_memory WHERE key NOT LIKE '${REFLECTION_PREFIX}%'\`).all()
  const { toArchive } = partitionMemories(memories)
  let archived = 0
  for (const m of toArchive) {
    db.prepare(\`INSERT INTO events (agent_id, type, summary) VALUES (?, 'memory_archived', ?)\`)
      .run(m.agent_id, JSON.stringify({ key: m.key, value: m.value, retention: m.retention, stability: m.stability }))
    db.prepare('DELETE FROM agent_memory WHERE agent_id=? AND key=?').run(m.agent_id, m.key)
    archived++
  }
  console.log('Memories archived:', archived, 'below retention threshold')

  // 2b. Reflection promotion sweep (L1→L2)
  //     Reflections with high stability are promoted to user_prefs for human review.
  //     They are NOT archived — they live until accepted or rejected.
  const candidates = getL1Candidates()
  let promoted = 0
  for (const c of candidates) {
    promoteL1toL2(c.agent_id, c.key)
    promoted++
  }
  if (promoted > 0) console.log('Reflections promoted to L2 (pending review):', promoted)

  // 3. Token budget — clean up old extension events (keep 7 days)
  const extPruned = db.prepare(\`DELETE FROM events WHERE agent_id='budget' AND type='extension' AND created_at < datetime('now', '-7 days')\`).run()
  console.log('Old budget extensions pruned:', extPruned.changes)

  // 4. Channel state — clear expired sticky agents
  const stickyPruned = db.prepare(\`DELETE FROM channel_state WHERE last_message < ?\`).run(Date.now() - 24 * 60 * 60 * 1000)
  console.log('Expired sticky agents cleared:', stickyPruned.changes)

  const stats = db.prepare('SELECT COUNT(*) as n FROM events').get()
  const memStats = db.prepare('SELECT COUNT(*) as n FROM agent_memory').get()
  const reflStats = db.prepare(\`SELECT COUNT(*) as n FROM agent_memory WHERE key LIKE '${REFLECTION_PREFIX}%'\`).get()
  console.log('Events:', stats.n, 'rows | Active memories:', memStats.n, '| Reflections:', reflStats.n)
})
"

  # 5. Truncate cron log files — prevent unbounded growth (keep last 500 lines each)
  for LOG in /tmp/majordomo-cron.log /tmp/majordomo-refresh.log /tmp/majordomo-media-warm.log /tmp/majordomo-maintenance.log; do
    if [ -f "$LOG" ]; then
      tail -500 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
    fi
  done
  echo "Cron logs rotated"

  # 6. Clean old JS bundles — keep only the current build
  ASSETS_DIR="/path/to/majordomo/server/public/assets"
  LATEST=$(ls -t "$ASSETS_DIR"/index-*.js 2>/dev/null | head -1)
  if [ -n "$LATEST" ]; then
    REMOVED=$(ls "$ASSETS_DIR"/index-*.js 2>/dev/null | grep -v "$LATEST" | wc -l | tr -d ' ')
    ls "$ASSETS_DIR"/index-*.js 2>/dev/null | grep -v "$LATEST" | xargs rm -f
    echo "JS bundles pruned: $REMOVED old files removed"
  fi
