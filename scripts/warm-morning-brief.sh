#!/bin/bash
# warm-morning-brief.sh — pre-warm the morning brief cache
# Runs at 07:25 so the brief is ready before the 07:30 push / first "morning brief" message
cd /path/to/majordomo
export PATH="/Users/youruser/.nvm/versions/node/v22.22.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
node -e "
import('./load-env.js').then(async () => {
  const jobQueue = (await import('./src/memory/job-queue.js')).default
  jobQueue.enqueue('morning_brief', {}, 'system')
  console.log('Morning brief job enqueued')
})
"
