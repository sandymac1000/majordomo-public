#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import 'dotenv/config'

const TOKEN_PATH = join(homedir(), '.majordomo', 'withings-token.json')

function getToken() {
  return JSON.parse(readFileSync(TOKEN_PATH))
}

async function refreshIfNeeded(token) {
  const expiresIn = token.expires_in ?? 3600
  const expiresAt = (token.created_at ?? 0) + expiresIn * 1000
  if (Date.now() < expiresAt - 60000) return token

  const r = await fetch('https://wbsapi.withings.net/v2/oauth2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      action: 'requesttoken',
      grant_type: 'refresh_token',
      client_id: process.env.WITHINGS_CLIENT_ID,
      client_secret: process.env.WITHINGS_CLIENT_SECRET,
      refresh_token: token.refresh_token,
    })
  })
  const data = await r.json()
  if (data.status === 0) {
    const fresh = { ...data.body, created_at: Date.now() }
    writeFileSync(TOKEN_PATH, JSON.stringify(fresh, null, 2))
    return fresh
  }
  throw new Error('Withings token refresh failed: ' + JSON.stringify(data))
}

async function withingsGet(action, params = {}) {
  let token = getToken()
  token = await refreshIfNeeded(token)
  const body = new URLSearchParams({ action, ...params })
  const r = await fetch('https://wbsapi.withings.net/measure', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Bearer ${token.access_token}`
    },
    body
  })
  return r.json()
}

// Measure types: 1=weight, 6=fat%, 8=fat mass, 76=muscle mass, 77=hydration, 88=bone mass
export async function getWeightHistory(startDate, endDate) {
  const params = { meastype: '1,6,8,76,77,88', category: 1 }
  if (startDate) params.startdate = Math.floor(new Date(startDate).getTime() / 1000)
  if (endDate) params.enddate = Math.floor(new Date(endDate).getTime() / 1000)

  const data = await withingsGet('getmeas', params)
  if (data.status !== 0) throw new Error('Withings error: ' + JSON.stringify(data))

  return (data.body?.measuregrps || []).map(grp => {
    const date = new Date(grp.date * 1000).toISOString().slice(0, 10)
    const measures = {}
    for (const m of grp.measures) {
      const value = m.value * Math.pow(10, m.unit)
      if (m.type === 1)  measures.weight_kg     = parseFloat(value.toFixed(2))
      if (m.type === 6)  measures.fat_percent    = parseFloat(value.toFixed(1))
      if (m.type === 8)  measures.fat_mass_kg    = parseFloat(value.toFixed(2))
      if (m.type === 76) measures.muscle_mass_kg = parseFloat(value.toFixed(2))
      if (m.type === 77) measures.hydration_kg   = parseFloat(value.toFixed(2))
      if (m.type === 88) measures.bone_mass_kg   = parseFloat(value.toFixed(2))
    }
    return { date, ...measures }
  }).filter(r => r.weight_kg)
}

export async function getLatestWeight() {
  const records = await getWeightHistory()
  return records[0] ?? null
}
