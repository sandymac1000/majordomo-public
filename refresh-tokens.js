import './load-env.js'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'

const CONFIG = join(homedir(), '.majordomo')
const REFRESH_THRESHOLD = 60 * 60 * 1000

function isExpiringSoon(token) {
  const expiresAt = token.created_at + (token.expires_in * 1000)
  return (expiresAt - Date.now()) < REFRESH_THRESHOLD
}

async function refreshWhoop() {
  const path = join(CONFIG, 'whoop-token.json')
  const token = JSON.parse(readFileSync(path))
  if (!isExpiringSoon(token)) { console.log('Whoop token OK — skipping'); return }
  console.log('Whoop token expiring — refreshing...')
  const res = await fetch('https://api.prod.whoop.com/oauth/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: process.env.WHOOP_CLIENT_ID,
      client_secret: process.env.WHOOP_CLIENT_SECRET,
    })
  })
  if (!res.ok) { console.error('Whoop refresh failed:', await res.text()); return }
  const newToken = await res.json()
  newToken.created_at = Math.floor(Date.now() / 1000)
  writeFileSync(path, JSON.stringify(newToken, null, 2))
  console.log('Whoop token refreshed ✓')
}

async function refreshWithings() {
  const path = join(CONFIG, 'withings-token.json')
  const token = JSON.parse(readFileSync(path))
  if (!isExpiringSoon(token)) { console.log('Withings token OK — skipping'); return }
  console.log('Withings token expiring — refreshing...')
  const res = await fetch('https://wbsapi.withings.net/v2/oauth2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      action: 'requesttoken',
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: process.env.WITHINGS_CLIENT_ID,
      client_secret: process.env.WITHINGS_CLIENT_SECRET,
    })
  })
  if (!res.ok) { console.error('Withings refresh failed:', await res.text()); return }
  const data = await res.json()
  if (data.status !== 0) { console.error('Withings error:', data); return }
  const newToken = { ...data.body, created_at: Math.floor(Date.now() / 1000) }
  writeFileSync(path, JSON.stringify(newToken, null, 2))
  console.log('Withings token refreshed ✓')
}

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
  await Promise.all([refreshWhoop(), refreshWithings(), refreshGoogle()])
  console.log('Done.')
}

main().catch(console.error)
