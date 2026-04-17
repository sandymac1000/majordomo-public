#!/usr/bin/env node
import 'dotenv/config'
import { createServer } from 'http'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'

const TOKEN_PATH = join(homedir(), '.majordomo', 'whoop-token.json')

const CLIENT_ID = process.env.WHOOP_CLIENT_ID
const CLIENT_SECRET = process.env.WHOOP_CLIENT_SECRET
const REDIRECT = 'http://localhost:3000'
const SCOPES = 'read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement offline'

const authUrl = `https://api.prod.whoop.com/oauth/oauth2/auth?response_type=code&client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT)}&scope=${encodeURIComponent(SCOPES)}&state=majrdm01`

console.log('\n🏋️  Authorise Majordomo to access your Whoop data:\n')
console.log(authUrl + '\n')

const server = createServer(async (req, res) => {
  const code = new URL(req.url, 'http://localhost:3000').searchParams.get('code')
  if (!code) return
  res.end('<h2 style="font-family:Georgia">Whoop authorised. You can close this tab.</h2>')
  server.close()

  const r = await fetch('https://api.prod.whoop.com/oauth/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT,
    })
  })

  const token = await r.json()
  if (token.access_token) {
    token.created_at = Date.now()
    writeFileSync(TOKEN_PATH, JSON.stringify(token, null, 2))
    console.log('✅ Whoop token saved to ~/.majordomo/whoop-token.json')
    const profile = await fetch('https://api.prod.whoop.com/developer/v1/user/profile/basic', {
      headers: { Authorization: `Bearer ${token.access_token}` }
    }).then(r => r.json())
    console.log('👤 Profile:', profile.first_name, profile.last_name, profile.email)
  } else {
    console.error('❌ Token error:', token)
  }
}).listen(3000)
