#!/usr/bin/env node
import * as readline from 'readline'

const API_KEY  = process.env.ANTHROPIC_API_KEY
const AGENT_ID = 'agent_011CZtQ3g3zCY7Qwzt3qHo73'
const ENV_ID   = 'env_01QRU2imhTL6Qnoot7rbeiVS'
const BASE     = 'https://api.anthropic.com/v1'
const HEADERS  = {
  'x-api-key': API_KEY,
  'anthropic-version': '2023-06-01',
  'anthropic-beta': 'managed-agents-2026-04-01',
  'content-type': 'application/json',
}

async function createSession() {
  const r = await fetch(`${BASE}/sessions`, {
    method: 'POST', headers: HEADERS,
    body: JSON.stringify({ agent: AGENT_ID, environment_id: ENV_ID, title: `debug-${Date.now()}` })
  })
  const d = await r.json()
  if (!d.id) throw new Error(JSON.stringify(d))
  return d.id
}

async function main() {
  const sessionId = await createSession()
  console.log(`Session: ${sessionId}`)

  await fetch(`${BASE}/sessions/${sessionId}/events`, {
    method: 'POST', headers: HEADERS,
    body: JSON.stringify({ events: [{ type: 'user.message', content: [{ type: 'text', text: 'Who am I?' }] }] })
  })

  const r = await fetch(`${BASE}/sessions/${sessionId}/events`, {
    headers: { ...HEADERS, accept: 'text/event-stream' }
  })

  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop()
    for (const line of lines) {
      if (line.trim()) console.log('RAW:', line)
    }
  }
}

main().catch(err => { console.error(err.message); process.exit(1) })
