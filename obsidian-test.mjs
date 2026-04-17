#!/usr/bin/env node
/**
 * obsidian-test.mjs — Obsidian REST API health check + read/write test harness
 * Run from majordomo root: node obsidian-test.mjs
 * 
 * Tests:
 *  1. Connectivity (local + tunnel)
 *  2. Auth token validity
 *  3. Vault listing
 *  4. Read existing note
 *  5. Write test note
 *  6. Append to test note
 *  7. Cleanup
 */

import './load-env.js'
import { appendToJournal, getTodayJournal, createEssay, appendAphorism } from './src/tools/journal.js'

const BASE_LOCAL  = 'http://localhost:27123'
const BASE_TUNNEL = process.env.OBSIDIAN_URL
const TOKEN       = process.env.OBSIDIAN_TOKEN

const GREEN  = '\x1b[32m✅\x1b[0m'
const RED    = '\x1b[31m❌\x1b[0m'
const YELLOW = '\x1b[33m⚠️\x1b[0m'
const BLUE   = '\x1b[34mℹ️\x1b[0m'

function pass(msg)  { console.log(`${GREEN} ${msg}`) }
function fail(msg)  { console.log(`${RED} ${msg}`) }
function warn(msg)  { console.log(`${YELLOW}  ${msg}`) }
function info(msg)  { console.log(`${BLUE}  ${msg}`) }

async function check(label, fn) {
  try {
    const result = await fn()
    pass(label + (result ? ` — ${result}` : ''))
    return true
  } catch (e) {
    fail(label + ` — ${e.message}`)
    return false
  }
}

async function testConnectivity(base, label) {
  const r = await fetch(`${base}/vault/`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(5000)
  })
  if (r.status === 401) throw new Error('Auth failed — token invalid or missing')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const data = await r.json()
  return `${data.files?.length ?? 0} items in vault root`
}

async function testWrite(base) {
  const path = '_test/majordomo-health-check.md'
  const content = `# Majordomo Health Check\n\nWritten: ${new Date().toISOString()}\n`
  const r = await fetch(`${base}/vault/${encodeURIComponent(path)}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'text/markdown' },
    body: content,
    signal: AbortSignal.timeout(5000)
  })
  if (!r.ok) throw new Error(`PUT failed: ${r.status} ${await r.text()}`)
  return `wrote ${content.length} bytes to ${path}`
}

async function testRead(base) {
  const path = '_test/majordomo-health-check.md'
  const r = await fetch(`${base}/vault/${encodeURIComponent(path)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(5000)
  })
  if (r.status === 404) throw new Error('File not found — write may have failed')
  if (!r.ok) throw new Error(`GET failed: ${r.status}`)
  const text = await r.text()
  return `read ${text.length} bytes`
}

async function testSearch(base, query) {
  const r = await fetch(`${base}/search/simple/?query=${encodeURIComponent(query)}&contextLength=50`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(5000)
  })
  if (!r.ok) throw new Error(`Search failed: ${r.status}`)
  const data = await r.json()
  return `${data.results?.length ?? 0} results for "${query}"`
}

async function testCleanup(base) {
  const path = '_test/majordomo-health-check.md'
  const r = await fetch(`${base}/vault/${encodeURIComponent(path)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(5000)
  })
  if (!r.ok && r.status !== 404) throw new Error(`DELETE failed: ${r.status}`)
  return 'test file removed'
}

async function main() {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log('  Majordomo — Obsidian Health Check')
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n')

  // --- Config ---
  info(`Token:   ${TOKEN ? TOKEN.slice(0,8) + '...' : 'MISSING'}`)
  info(`Local:   ${BASE_LOCAL}`)
  info(`Tunnel:  ${BASE_TUNNEL || 'not set in .env'}`)
  console.log()

  if (!TOKEN) {
    fail('OBSIDIAN_TOKEN not set — cannot proceed')
    process.exit(1)
  }

  // --- Local connectivity ---
  console.log('[ Local Obsidian API ]')
  const localOk = await check('Connectivity', () => testConnectivity(BASE_LOCAL, 'local'))
  if (localOk) {
    await check('Write test note', () => testWrite(BASE_LOCAL))
    await check('Read test note back', () => testRead(BASE_LOCAL))
    await check('Search "nPlan"', () => testSearch(BASE_LOCAL, 'nPlan'))
    await check('Search "Neuromorphic"', () => testSearch(BASE_LOCAL, 'Neuromorphic'))
    await check('Cleanup test note', () => testCleanup(BASE_LOCAL))
  } else {
    warn('Local API unreachable — is Obsidian running with Local REST API plugin enabled?')
  }

  console.log()

  // --- Tunnel connectivity ---
  console.log('[ Cloudflare Tunnel ]')
  if (!BASE_TUNNEL) {
    warn('OBSIDIAN_URL not set — tunnel not configured')
  } else {
    const tunnelOk = await check('Connectivity', () => testConnectivity(BASE_TUNNEL, 'tunnel'))
    if (!tunnelOk) {
      warn('Tunnel unreachable — server may need restart to get new URL')
      warn('journal.js uses localhost:27123 directly — this is fine for server-side writes')
      warn('Vault tab search uses OBSIDIAN_URL — this will fail if tunnel is down')
    }
  }

  console.log()

  // --- journal.js function tests ---
  console.log('[ journal.js Functions ]')
  await check('appendToJournal()', () => appendToJournal('🧪 Health check test entry — safe to delete'))
  await check('getTodayJournal()', async () => {
    const content = await getTodayJournal()
    if (!content || content === 'No journal entries yet today.') throw new Error('No content returned')
    return `${content.length} chars`
  })
  await check('appendAphorism()', () => appendAphorism('Test aphorism — safe to delete'))
  await check('createEssay()', () => createEssay('_Test Essay', 'This is a test essay. Safe to delete.'))

  console.log()

  // --- Summary ---
  console.log('[ Entity Note Status ]')
  const essays = await fetch(`${BASE_LOCAL}/vault/Essays/`, {
    headers: { Authorization: `Bearer ${TOKEN}` }
  }).then(r => r.ok ? r.json() : { files: [] }).catch(() => ({ files: [] }))
  
  const journals = await fetch(`${BASE_LOCAL}/vault/Journal/`, {
    headers: { Authorization: `Bearer ${TOKEN}` }
  }).then(r => r.ok ? r.json() : { files: [] }).catch(() => ({ files: [] }))

  info(`Essays folder:  ${essays.files?.length ?? 0} files — ${essays.files?.join(', ') || 'empty'}`)
  info(`Journal folder: ${journals.files?.length ?? 0} files`)

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log('  Done.')
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n')
}

main().catch(e => {
  fail('Unhandled error: ' + e.message)
  process.exit(1)
})
