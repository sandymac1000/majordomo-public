import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import 'dotenv/config'

const TOKEN_PATH = join(homedir(), '.majordomo', 'whoop-token.json')

function getToken() {
  return JSON.parse(readFileSync(TOKEN_PATH))
}

async function refreshIfNeeded(token) {
  const expiresIn = token.expires_in ?? 3600
  const createdAt = token.created_at ?? 0
  const expiresAt = createdAt + expiresIn * 1000
  if (Date.now() < expiresAt - 60000) return token

  const r = await fetch('https://api.prod.whoop.com/oauth/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: process.env.WHOOP_CLIENT_ID,
      client_secret: process.env.WHOOP_CLIENT_SECRET,
      scope: 'read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement offline',
    })
  })
  const fresh = await r.json()
  if (fresh.error) throw new Error(`Whoop refresh failed: ${fresh.error_description}`)
  fresh.created_at = Date.now()
  writeFileSync(TOKEN_PATH, JSON.stringify(fresh, null, 2))
  return fresh
}

async function whoopGet(path) {
  let token = getToken()
  token = await refreshIfNeeded(token)
  const r = await fetch(`https://api.prod.whoop.com/developer/${path}`, {
    headers: { Authorization: `Bearer ${token.access_token}` }
  })
  if (!r.ok) throw new Error(`Whoop API error: ${r.status} ${await r.text()}`)
  return r.json()
}

export async function getRecovery() {
  const d = await whoopGet('v2/recovery?limit=1')
  return d.records?.[0] ?? null
}

export async function getSleep() {
  const d = await whoopGet('v2/activity/sleep?limit=1')
  return d.records?.[0] ?? null
}

export async function getCycle() {
  const d = await whoopGet('v2/cycle?limit=1')
  return d.records?.[0] ?? null
}

export async function getWorkouts(limit = 5) {
  const d = await whoopGet(`v2/activity/workout?limit=${limit}`)
  return d.records ?? []
}

export async function getBodyMeasurement() {
  return whoopGet('v1/user/measurement/body')
}

export async function getDailySummary() {
  const [recovery, sleep, cycle] = await Promise.all([getRecovery(), getSleep(), getCycle()])
  return { recovery, sleep, cycle, fetched_at: new Date().toISOString() }
}
