#!/usr/bin/env node
import 'dotenv/config'
import * as readline from 'readline'
import { buildMemoryContext, writeEvent, writePreference, saveWhoopSnapshot } from './src/memory/memory.js'
import { getDailySummary } from './src/tools/whoop.js'
import { getLatestWeight } from './src/tools/withings.js'
import Database from 'better-sqlite3'

const API_KEY  = process.env.ANTHROPIC_API_KEY
const AGENT_ID = 'agent_011CZv9buG8C1WGmuHzw5H3z'
const ENV_ID   = 'env_01QRU2imhTL6Qnoot7rbeiVS'
const BASE     = 'https://api.anthropic.com/v1'
const H = { 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'managed-agents-2026-04-01' }

const get  = p => fetch(`${BASE}${p}`, { headers: H }).then(r => r.json())
const post = (p,b) => fetch(`${BASE}${p}`, { method:'POST', headers:{...H,'content-type':'application/json'}, body:JSON.stringify(b) }).then(r=>r.json())

function startSpinner() {
  const frames = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏']
  let i = 0, secs = 0, ticks = 0
  const iv = setInterval(() => {
    ticks++
    if (ticks % 10 === 0) secs++
    i = (i + 1) % frames.length
    process.stdout.write(`\r${frames[i]} thinking... ${secs}s`)
  }, 100)
  return () => { clearInterval(iv); process.stdout.write('\r' + ' '.repeat(30) + '\r') }
}

function formatWhoop(w) {
  if (!w?.recovery) return ''
  const r = w.recovery.score
  const s = w.sleep?.score
  const c = w.cycle?.score
  const dataDate = w.recovery?.created_at?.slice(0,10) ?? 'unknown'
  const today = new Date().toISOString().slice(0,10)
  const staleness = dataDate !== today ? ` (STALE - from ${dataDate}, Whoop not worn recently)` : ' (today)'
  return `\n## Whoop Data${staleness}
- Recovery: ${r.recovery_score}% | HRV: ${r.hrv_rmssd_milli.toFixed(0)}ms | RHR: ${r.resting_heart_rate}bpm
- Sleep performance: ${s?.sleep_performance_percentage}% | Efficiency: ${s?.sleep_efficiency_percentage?.toFixed(0)}%
- Strain: ${c?.strain?.toFixed(1)} | Avg HR: ${c?.average_heart_rate}bpm`
}

async function createSession(memoryContext, whoopContext) {
  const system = `You are Majordomo, Sandy McKinnon personal chief of staff. Sandy is Chair of Twin Path Ventures, board member of Outportal/Stacker, nPlan, EOLA, Lifebit. Direct, concise, no filler. Use tools to check calendar and email when asked.${memoryContext ? '\n\n# Memory\n' + memoryContext : ''}${whoopContext ? '\n\n# Health Data\n' + whoopContext : ''}`
  const d = await post('/sessions', {
    agent: AGENT_ID,
    environment_id: ENV_ID,
    title: `md-${Date.now()}`,
    vault_ids: ['vlt_011CZv4x3t2YnrzLK3KoyjGX'],
    metadata: { system_override: system.slice(0, 500) }
  })
  if (!d.id) throw new Error(JSON.stringify(d))
  return d.id
}

async function chat(sid, text) {
  await post(`/sessions/${sid}/events`, {
    events: [{ type: 'user.message', content: [{ type: 'text', text }] }]
  })
  const stop = startSpinner()
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 1000))
    const st = await get(`/sessions/${sid}`)
    if (st.status === 'idle') break
  }
  await new Promise(r => setTimeout(r, 200))
  const d = await get(`/sessions/${sid}/events?limit=100`)
  const msg = (d.data || []).filter(e => e.type === 'agent.message').pop()
  const txt = (msg?.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim()
  stop()
  console.log(`Majordomo: ${txt || '(no response)'}\n`)
  return txt
}

async function main() {
  const memoryContext = buildMemoryContext()
  let whoopContext = ''
  try {
    const whoop = await getDailySummary()
    whoopContext = formatWhoop(whoop)
    saveWhoopSnapshot(whoop)
    console.log('✓ Whoop data loaded')
  } catch { console.log('⚠ Whoop unavailable') }

  let withingsContext = ''
  try {
    const w = await getLatestWeight()
    if (w) {
      const today = new Date().toISOString().slice(0,10)
      const stale = w.date !== today ? ` (from ${w.date})` : ' (today)'
      const db = new Database('./majordomo.sqlite')
      const trend = db.prepare(`SELECT date, weight_kg, fat_percent, muscle_mass_kg FROM withings_history ORDER BY date DESC LIMIT 5`).all()
      const oldest = db.prepare(`SELECT date, weight_kg, fat_percent, muscle_mass_kg FROM withings_history ORDER BY date ASC LIMIT 1`).get()
      const trendStr = trend.map(r => `${r.date}: ${r.weight_kg}kg / ${r.fat_percent}% fat / ${r.muscle_mass_kg}kg muscle`).join(', ')
      withingsContext = `\n## Weight Data (315 readings, ${oldest?.date} to ${w.date})\n- Latest: ${w.weight_kg}kg | Fat: ${w.fat_percent}% | Muscle: ${w.muscle_mass_kg}kg\n- Starting point: ${oldest?.weight_kg}kg / ${oldest?.fat_percent}% fat / ${oldest?.muscle_mass_kg}kg muscle\n- Recent trend (last 5): ${trendStr}\n- Target: ~90kg`
      console.log('✓ Withings data loaded')
    }
  } catch { console.log('⚠ Withings unavailable') }

  console.log('Starting Majordomo...')
  const sid = await createSession(memoryContext, whoopContext)
  console.log(`Session: ${sid}\nCtrl+C to exit.\n`)

  const transcript = []
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  rl.on('close', async () => {
    if (transcript.length) {
      writeEvent(sid, `Topics: ${transcript.slice(0,3).join('; ')}`)
      console.log('\nSession saved to memory.')
    }
  })

  await chat(sid, `Health context for this session: ${whoopContext}${withingsContext}`)

  const ask = () => rl.question('You: ', async input => {
    if (!input.trim()) return ask()
    const reply = await chat(sid, input.trim())
    transcript.push(input.trim().slice(0, 60))
    ask()
  })
  ask()
}

main().catch(e => { console.error(e.message); process.exit(1) })
