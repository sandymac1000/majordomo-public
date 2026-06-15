import './load-env.js'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'

const CONFIG = join(homedir(), '.majordomo')

async function refreshGoogle() {
  const path = join(CONFIG, 'token.json')
  const token = JSON.parse(readFileSync(path))
  if (token.expiry_date && (token.expiry_date - Date.now()) > 5 * 60 * 1000) {
    console.log('Google token OK — skipping'); return
  }
  console.log('Google token expiring — refreshing...')
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
    })
  })
  if (!res.ok) { console.error('Google refresh failed:', await res.text()); return }
  const data = await res.json()
  token.access_token = data.access_token
  token.expiry_date = Date.now() + (data.expires_in * 1000)
  writeFileSync(path, JSON.stringify(token, null, 2))
  console.log('Google token refreshed ✓')
}

async function main() {
  console.log(`Token refresh — ${new Date().toISOString()}`)
  await refreshGoogle()
  console.log('Done.')
}

main().catch(console.error)
