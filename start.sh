#!/bin/bash
cd ~/dev/majordomo

export PATH="/Users/youruser/.nvm/versions/node/v22.22.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

FUNNEL_STATUS=$(/opt/homebrew/bin/tailscale funnel status 2>/dev/null)
if echo "$FUNNEL_STATUS" | grep -q "your-machine.your-tailnet.ts.net"; then
  echo "✅ Tailscale Funnel: https://your-machine.your-tailnet.ts.net"
else
  echo "⏳ Starting Tailscale Funnel..."
  /opt/homebrew/bin/tailscale funnel --bg 3001
  echo "✅ Tailscale Funnel: https://your-machine.your-tailnet.ts.net"
fi

rm -f /tmp/cf-obsidian.log
/opt/homebrew/bin/cloudflared tunnel --url http://localhost:27123 --logfile /tmp/cf-obsidian.log &

sleep 6
OBSIDIAN_URL=$(grep -o 'https://[a-z-]*\.trycloudflare\.com' /tmp/cf-obsidian.log | head -1)
sed -i '' "s|OBSIDIAN_URL=.*|OBSIDIAN_URL=$OBSIDIAN_URL|" .env
echo "✅ Obsidian tunnel: $OBSIDIAN_URL"

node server.js
