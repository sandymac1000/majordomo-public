#!/bin/bash
# warm-media-cache.sh — pre-fetch media digest into SQLite cache
# Runs at 08:00 so cache is hot before the user's morning "y" reply
cd /path/to/majordomo
export PATH="/Users/youruser/.nvm/versions/node/v22.22.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
node -e "
import('./load-env.js').then(async () => {
  const { runMediaAgent } = await import('./src/agents/media-agent.js')
  const db = (await import('./src/memory/db.js')).default
  const result = await runMediaAgent('morning pre-warm', { format: 'structured', hours: 48 })
  const payload = JSON.stringify({ ...result, fetchedAt: Date.now() })
  db.prepare(\`INSERT INTO agent_memory (agent_id, key, value, updated_at)
    VALUES ('system','media_digest_cache',?,datetime('now'))
    ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')\`
  ).run(payload)
  console.log('Media cache warmed:', result.totalFetched, 'items from', result.feedCount, 'feeds')
})
"
