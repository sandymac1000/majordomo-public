#!/bin/bash
cd /path/to/majordomo
export PATH="/Users/youruser/.nvm/versions/node/v22.22.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
node -e "import('./src/tools/health-sync.js').then(({syncHealth}) => syncHealth())"
