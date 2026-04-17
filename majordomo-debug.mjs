#!/usr/bin/env node
const API_KEY  = process.env.ANTHROPIC_API_KEY
const AGENT_ID = 'agent_011CZtQ3g3zCY7Qwzt3qHo73'
const ENV_ID   = 'env_01QRU2imhTL6Qnoot7rbeiVS'
const BASE     = 'https://api.anthropic.com/v1'
const H = { 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'managed-agents-2026-04-01' }

const get  = p => fetch(`${BASE}${p}`, { headers: H }).then(r => r.json())
const post = (p, b) => fetch(`${BASE}${p}`, {
  method: 'POST', headers: { ...H, 'content-type': 'application/json' },
  body: JSON.stringify(b)
}).then(r => r.json())

// ── 1. Create session
console.log('[1] Creating session...')
const s = await post('/sessions', { agent: AGENT_ID, environment_id: ENV_ID, title: `debug-${Date.now()}` })
console.log('[1] Session id:', s.id, 'status:', s.status)

// ── 2. Snapshot events before send
console.log('[2] Fetching events before send...')
const before = await get(`/sessions/${s.id}/events?limit=100`)
console.log('[2] Events before:', before.data?.length, before.data?.map(e=>e.type))

// ── 3. Send message
console.log('[3] Sending message...')
const sent = await post(`/sessions/${s.id}/events`, {
  events: [{ type: 'user.message', content: [{ type: 'text', text: 'Who am I?' }] }]
})
console.log('[3] Send response:', JSON.stringify(sent).slice(0,200))

// ── 4. Poll status every second
console.log('[4] Polling for idle...')
for (let i = 0; i < 30; i++) {
  await new Promise(r => setTimeout(r, 1000))
  const st = await get(`/sessions/${s.id}`)
  console.log(`[4] t=${i+1}s status=${st.status} output_tokens=${st.usage?.output_tokens}`)
  if (st.status === 'idle') break
}

// ── 5. Wait 2s then fetch all events
console.log('[5] Waiting 2s then fetching events...')
await new Promise(r => setTimeout(r, 2000))
const after = await get(`/sessions/${s.id}/events?limit=100`)
console.log('[5] Total events:', after.data?.length)
for (const e of after.data || []) {
  const content = JSON.stringify(e.content ?? '').slice(0, 150)
  console.log(`[5]   type=${e.type} content=${content}`)
}

// ── 6. Extract agent message
console.log('[6] Extracting agent.message...')
const msgs = (after.data || []).filter(e => e.type === 'agent.message')
console.log('[6] agent.message count:', msgs.length)
for (const m of msgs) {
  const txt = (m.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim()
  console.log('[6]   text length:', txt.length, 'preview:', txt.slice(0,100))
}
