#!/usr/bin/env node
import 'dotenv/config'
import { createServer } from 'http'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'

const TOKEN_PATH = join(homedir(), '.majordomo', 'withings-token.json')

const CLIENT_ID = process.env.WITHINGS_CLIENT_ID
const CLIENT_SECRET = process.env.WITHINGS_CLIENT_SECRET
const REDIRECT = 'http://localhost:3001'

const authUrl = `https://account.withings.com/oauth2_user/authorize2?response_type=code&client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT)}&scope=user.metrics&state=majrdm01`

console.log('\n⚖️  Authorise Majordomo to access your Withings data:\n')
console.log(authUrl + '\n')

createServer(async (req, res) => {
  const code = new URL(req.url, 'http://localhost:3001').searchParams.get('code')
  if (!code) return
  res.end('<h2 style="font-family:Georgia">Withings authorised. You can close this tab.</h2>')

  const r = await fetch('https://wbsapi.withings.net/v2/oauth2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      action: 'requesttoken',
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      code,
      redirect_uri: REDIRECT,
    })
  })

  const data = await r.json()
  if (data.status === 0) {
    const token = { ...data.body, created_at: Math.floor(Date.now() / 1000) }
    writeFileSync(TOKEN_PATH, JSON.stringify(token, null, 2))
    console.log('✅ Withings token saved to ~/.majordomo/withings-token.json')
    console.log('👤 User ID:', token.userid)
    process.exit(0)
  } else {
    console.error('❌ Error:', data)
    process.exit(1)
  }
}).listen(3001)
