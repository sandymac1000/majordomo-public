import './load-env.js'

process.on('uncaughtException',  (err)    => console.error('UNCAUGHT EXCEPTION:', err.message, err.stack))
process.on('unhandledRejection', (reason) => console.error('UNHANDLED REJECTION:', reason))

import whatsappWebhook  from './src/tools/whatsapp-webhook.js'
import telegramWebhook  from './src/tools/telegram-webhook.js'
import { startWorker }  from './src/agents/worker.js'
import express from 'express'
import cors from 'cors'
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs'
import { homedir } from 'os'
import { createServer as createHttps } from 'https'
import { logEvent, getTodayTokens, trackTokens, getEffectiveBudgetLimit, getExternalAgentCallCount } from './src/memory/db.js'
import db from './src/memory/db.js'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const configPath = join(__dirname, 'config/sandy.json')
const app = express()

app.use(cors())
app.use(whatsappWebhook)
app.use(telegramWebhook)
app.use(express.json())

app.use(express.static(join(__dirname, 'server/public')))

// --- Chat ---

app.post('/api/chat', async (req, res) => {
  const { message } = req.body
  const budget = getTodayTokens()
  if (budget.total_used >= getEffectiveBudgetLimit()) {
    return res.json({ response: 'Daily token budget exhausted.', tokens: 0 })
  }
  try {
    const { runConcierge } = await import('./src/agents/concierge.js')
    let responseText = ''
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = (chunk) => {
      const line = chunk.toString()
      if (!line.startsWith('⚙️') && !line.startsWith('🏃') && !line.startsWith('🧠') &&
          !line.startsWith('Majordomo') && !line.startsWith('Tokens') && !line.startsWith('\n\n')) {
        responseText += line
      }
      origWrite(chunk)
      return true
    }
    await runConcierge(message, { channel: 'web' })
    process.stdout.write = origWrite
    res.json({ response: responseText.trim() || 'Done.', tokens: getTodayTokens().total_used })
  } catch (err) {
    res.status(500).json({ response: 'Server error: ' + err.message, tokens: 0 })
  }
})

app.get('/api/chat/history', (req, res) => {
  const rows = db.prepare(`
    SELECT agent_id, type, summary, created_at
    FROM events WHERE type = 'chat'
    ORDER BY id DESC LIMIT 20
  `).all()
  res.json(rows.reverse())
})

// --- Status + budget ---

app.get('/api/status', async (req, res) => {
  const { getStatus } = await import('./src/tools/status.js')
  res.json(await getStatus())
})

app.get('/api/budget', (req, res) => res.json(getTodayTokens()))

// --- Log ---

app.get('/api/log', (req, res) => {
  res.json(db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 200').all())
})

// --- Soul files ---

const soulsDir = join(__dirname, 'config/souls')

app.get('/api/souls', (req, res) => {
  try {
    const files = readdirSync(soulsDir).filter(f => f.endsWith('.md'))
    res.json(files.map(f => f.replace('.md', '')))
  } catch { res.json([]) }
})

app.get('/api/souls/:name', (req, res) => {
  try {
    const content = readFileSync(join(soulsDir, `${req.params.name}.md`), 'utf8')
    res.json({ content })
  } catch { res.status(404).json({ error: 'Soul not found' }) }
})

app.post('/api/souls/:name', (req, res) => {
  try {
    writeFileSync(join(soulsDir, `${req.params.name}.md`), req.body.content)
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// --- Memory (Ebbinghaus) ---

app.get('/api/memory/fading', (req, res) => {
  try {
    const threshold = parseFloat(req.query.threshold || '0.35')
    const now = Date.now()
    const rows = db.prepare('SELECT * FROM agent_memory ORDER BY stability ASC').all()
    const fading = rows
      .map(m => {
        const days = m.last_accessed
          ? (now - new Date(m.last_accessed).getTime()) / 86400000
          : 999
        const stability = m.stability || 1.0
        const retention = Math.exp(-days / Math.max(stability, 0.01))
        return { ...m, retention: Math.round(retention * 1000) / 1000, days_since: Math.round(days * 10) / 10 }
      })
      .filter(m => m.retention < threshold)
      .sort((a, b) => a.retention - b.retention)
      .slice(0, 30)
    res.json({ memories: fading })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/memory/reinforce', (req, res) => {
  try {
    const { agent_id, key } = req.body
    if (!agent_id || !key) return res.status(400).json({ error: 'agent_id and key required' })
    const row = db.prepare('SELECT * FROM agent_memory WHERE agent_id=? AND key=?').get(agent_id, key)
    if (!row) return res.status(404).json({ error: 'Memory not found' })
    const accessCount = (row.access_count || 0) + 1
    const newStability = (row.stability || 1.0) * (1 + 0.3 / Math.sqrt(Math.max(accessCount, 1)))
    db.prepare(`
      UPDATE agent_memory
      SET last_accessed=datetime('now'), access_count=?, stability=?
      WHERE agent_id=? AND key=?
    `).run(accessCount, newStability, agent_id, key)
    res.json({ ok: true, new_stability: Math.round(newStability * 100) / 100 })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// --- Memory promotion (Hebbian ladder) ---

app.get('/api/memory/promotions', async (req, res) => {
  try {
    const { getPromotionCandidates } = await import('./src/memory/promotion.js')
    res.json({ candidates: getPromotionCandidates() })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/memory/promotions/:id/accept', async (req, res) => {
  try {
    const { acceptPromotion } = await import('./src/memory/promotion.js')
    const result = acceptPromotion(parseInt(req.params.id), req.body?.text || null)
    res.json({ ok: true, ...result })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/memory/promotions/:id/reject', async (req, res) => {
  try {
    const { rejectPromotion } = await import('./src/memory/promotion.js')
    rejectPromotion(parseInt(req.params.id))
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// --- Config ---

app.get('/api/config', (req, res) => {
  res.json(JSON.parse(readFileSync(configPath)))
})
app.post('/api/config', (req, res) => {
  writeFileSync(configPath, JSON.stringify(req.body, null, 2))
  res.json({ ok: true })
})

// --- External agents ---

app.get('/api/external-agents', (req, res) => {
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  const defs   = config.external_agents || {}
  const result = {}
  for (const [id, def] of Object.entries(defs)) {
    result[id] = {
      enabled:           def.enabled,
      model:             def.model,
      provider:          def.provider,
      use_for:           def.use_for || [],
      max_calls_per_day: def.token_policy?.max_calls_per_day || 10,
      calls_today:       getExternalAgentCallCount(id),
    }
  }
  res.json(result)
})

app.patch('/api/external-agents/:id', (req, res) => {
  const { id }      = req.params
  const { enabled } = req.body
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  if (!config.external_agents?.[id]) return res.status(404).json({ error: 'agent not found' })
  config.external_agents[id].enabled = Boolean(enabled)
  writeFileSync(configPath, JSON.stringify(config, null, 2))
  res.json({ ok: true, id, enabled: config.external_agents[id].enabled })
})

// --- Vault ---

app.get('/api/vault/search', async (req, res) => {
  const q = req.query.q || ''
  try {
    // v3.5.0+: POST /search/ with JSON Logic
    const r = await fetch('http://localhost:27123/search/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OBSIDIAN_TOKEN}`,
        'Content-Type': 'application/vnd.olrapi.jsonlogic+json',
      },
      body: JSON.stringify({ 'in': [q, { 'var': 'content' }] }),
    })
    const d = await r.json()
    res.json({ results: (Array.isArray(d) ? d : [])
      .filter(x => x.result)
      .map(x => ({
        path: x.filename,
        name: x.filename.split('/').pop().replace('.md', ''),
        excerpt: '',
      }))
    })
  } catch { res.json({ results: [] }) }
})

app.get('/api/vault/note', async (req, res) => {
  const path = req.query.path || ''
  try {
    const r = await fetch(`http://localhost:27123/vault/${encodeURIComponent(path)}`, {
      headers: { Authorization: `Bearer ${process.env.OBSIDIAN_TOKEN}` }
    })
    res.json({ content: await r.text() })
  } catch { res.json({ content: 'Error loading note.' }) }
})

app.get('/api/journal/today', async (req, res) => {
  const { getTodayJournal } = await import('./src/tools/journal.js')
  const content = await getTodayJournal().catch(() => 'No journal entries yet today.')
  res.json({ content })
})

app.post('/api/journal/write', async (req, res) => {
  const { mode, text, title } = req.body
  try {
    const { appendToJournal, createEssay, appendAphorism } = await import('./src/tools/journal.js')
    let result
    if (mode === 'essay')    result = await createEssay(title || 'Untitled', text)
    else if (mode === 'aphorism') result = await appendAphorism(text)
    else                     result = await appendToJournal(text)
    res.json({ ok: true, result })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// --- Media — SQLite-persisted cache survives server restarts ---

const MEDIA_CACHE_TTL = 30 * 60 * 1000 // 30 min

function getMediaCache() {
  try {
    const row = db.prepare(`SELECT value, created_at FROM agent_memory WHERE agent_id='system' AND key='media_digest_cache'`).get()
    if (!row) return null
    const age = Date.now() - new Date(row.created_at).getTime()
    return { data: JSON.parse(row.value), age }
  } catch { return null }
}

function setMediaCache(data) {
  try {
    db.prepare(`INSERT INTO agent_memory (agent_id, key, value, updated_at) VALUES ('system','media_digest_cache',?,datetime('now'))
      ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`
    ).run(JSON.stringify(data))
  } catch (e) { console.error('Media cache write failed:', e.message) }
}

app.get('/api/media/digest', async (req, res) => {
  const force    = req.query.force    === '1'
  const staleOk  = req.query.stale_ok === '1'
  const cached   = getMediaCache()

  // stale_ok: return whatever is cached, never call Claude (used on tab mount)
  if (staleOk && cached) return res.json({ ...cached.data, cached: true, ageMs: cached.age })
  if (staleOk)           return res.json({ topItems: [], newFind: null, alsoWorthALook: [], allItems: [], cached: false, empty: true })

  // Normal path: return fresh cache if within TTL, otherwise refetch
  if (!force && cached && cached.age < MEDIA_CACHE_TTL) {
    return res.json({ ...cached.data, cached: true, ageMs: cached.age })
  }
  try {
    const { runMediaAgent } = await import('./src/agents/media-agent.js')
    const config = JSON.parse(readFileSync(configPath, 'utf8'))
    const result = await runMediaAgent('web digest', { format: 'structured', hours: 48, config })
    const payload = { ...result, fetchedAt: Date.now() }
    setMediaCache(payload)
    res.json({ ...payload, cached: false, ageMs: 0 })
  } catch (err) {
    if (cached) return res.json({ ...cached.data, cached: true, stale: true, ageMs: cached.age })
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/media/items', async (req, res) => {
  const hours = Math.min(parseInt(req.query.hours) || 48, 168)
  try {
    const { getRecentItems } = await import('./src/tools/rss.js')
    const items = await getRecentItems(hours)
    res.json({ items, total: items.length, hours })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// --- Work / Entity ingest ---

import multer from 'multer'
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } })

// Pre-flight cost estimate — no Claude call, instant
app.post('/api/work/estimate', upload.single('file'), async (req, res) => {
  try {
    const { taskType = 'custom', agentModel = 'claude-sonnet-4-6', instruction = '' } = req.body
    const { estimate, formatEstimate } = await import('./src/tools/cost-estimator.js')
    const docChars = req.file ? req.file.size * 0.85 : 0  // rough char estimate from bytes
    const est = estimate({ docChars, taskType, agentModel, instruction })
    res.json({ ...est, formatted: formatEstimate(est) })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

app.post('/api/work/ingest', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' })
  const { intent = 'Summarise this document.', taskType = 'custom', entity = '', entityId = '', estimatedTokens = 0 } = req.body

  try {
    // Budget check via AgentContext — no Claude call, pure SQLite
    const { createAgentContext } = await import('./src/memory/agent-context.js')
    const ctx = createAgentContext({ userIntent: intent, channel: 'web' })
    if (ctx.budgetRemaining <= 0) {
      return res.status(402).json({ ok: false, error: 'Daily token budget exhausted. Reply "more" on Telegram to extend.' })
    }

    // Extract document text
    const { extractText } = await import('./src/tools/ingest.js')
    const extracted = await extractText(req.file.buffer, req.file.originalname)

    // Sean analyses directly — no MD routing needed, intent is explicit
    const { analyzeDocument, analyzeDocumentWithMOE } = await import('./src/tools/researcher.js')
    const serverConfig = JSON.parse(readFileSync(configPath, 'utf8'))
    const moeEnabled   = serverConfig?.external_agents?.['grok-sean']?.enabled
    const analysis = moeEnabled
      ? await analyzeDocumentWithMOE(extracted.text, intent, entity, serverConfig, ctx)
      : await analyzeDocument(extracted.text, intent, entity, ctx)

    // Record actual vs estimated for Welford calibration
    if (estimatedTokens) {
      const { recordActual } = await import('./src/tools/cost-estimator.js')
      recordActual(taskType, parseInt(estimatedTokens), analysis.tokens, 0)
    }

    res.json({
      ok:        true,
      result:    analysis.text,
      agent:     analysis.agent,
      tokens:    analysis.tokens,
      vaultPath: analysis.vaultPath,
      filename:  req.file.originalname,
      entity,
      wordCount: extracted.wordCount,
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// --- Calendar import ---

// Phase 1: extract only — returns preview for the user to review
app.post('/api/work/calendar-extract', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' })
  try {
    const { extractCalendarEntries } = await import('./src/tools/calendar-import.js')
    const result = await extractCalendarEntries(req.file.buffer, req.file.mimetype || 'application/pdf')
    res.json({ ok: true, ...result })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// Phase 2: confirm — creates reviewed entries in Google Calendar
app.post('/api/work/calendar-confirm', async (req, res) => {
  const { entries } = req.body
  if (!entries?.length) return res.status(400).json({ error: 'No entries provided' })
  try {
    const { confirmCalendarImport } = await import('./src/tools/calendar-import.js')
    const result = await confirmCalendarImport(entries)
    res.json({ ok: true, ...result })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// --- Ingest (legacy stub) ---

app.post('/api/ingest', (req, res) => {
  res.json({ message: 'Use /api/work/ingest for document processing.' })
})

// --- System restart + token refresh ---

app.post('/api/system/restart', (req, res) => {
  res.json({ ok: true, message: 'Restarting…' })
  console.log('Restart requested via console')
  setTimeout(() => process.exit(0), 300) // launchd KeepAlive restarts it
})

app.post('/api/system/refresh-tokens', async (req, res) => {
  try {
    const { execFile } = await import('child_process')
    const { promisify } = await import('util')
    const exec = promisify(execFile)
    const { stdout, stderr } = await exec('node', ['refresh-tokens.js'], {
      cwd: __dirname, timeout: 30000, env: { ...process.env }
    })
    const output = (stdout + stderr).trim()
    console.log('[refresh-tokens]', output)
    res.json({ ok: true, output })
  } catch (e) {
    console.error('[refresh-tokens] failed:', e.message)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// --- Token status ---

app.get('/api/system/token-status', (req, res) => {
  const CONFIG = join(homedir(), '.majordomo')

  function googleInfo() {
    try {
      const t = JSON.parse(readFileSync(join(CONFIG, 'token.json')))
      const expiresIn = t.expiry_date ? Math.round((t.expiry_date - Date.now()) / 1000) : null
      return { ok: expiresIn === null || expiresIn > 0, expiresIn, hasRefreshToken: !!t.refresh_token }
    } catch { return { ok: false, error: 'Token file missing' } }
  }

  res.json({
    google: { ...googleInfo() },
  })
})

// --- SPA fallback (must be after all API routes) ---

app.get('/{*path}', (req, res) => {
  res.sendFile(join(__dirname, 'server/public/index.html'))
})

// --- Boot ---

async function boot() {
  const PORT  = parseInt(process.env.PORT  || '3001')
  const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || '3443')

  const certPath = join(__dirname, 'certs/majordomo.crt')
  const keyPath  = join(__dirname, 'certs/majordomo.key')
  const hasCert  = existsSync(certPath) && existsSync(keyPath)

  const onReady = async () => {
    const _b = getTodayTokens()
    console.log(`Budget: ${_b.total_used.toLocaleString()} / ${_b.effective_limit.toLocaleString()} tokens today · £${_b.cost_gbp}`)
    const serverUrl = process.env.SERVER_URL || `https://your-machine.your-tailnet.ts.net`
    import('./src/tools/telegram.js')
      .then(({ setupTelegramWebhook }) => setupTelegramWebhook(serverUrl))
      .catch(e => console.error('Telegram webhook setup failed:', e.message))

    // Ebbinghaus sweep on startup — catches up if cron missed while machine was sleeping
    import('./src/memory/db.js').then(async ({ default: db }) => {
      const { partitionMemories } = await import('./src/memory/ebbinghaus.js')
      const { REFLECTION_PREFIX }  = await import('./src/memory/promotion.js')
      const memories = db.prepare(`SELECT * FROM agent_memory WHERE key NOT LIKE '${REFLECTION_PREFIX}%'`).all()
      const { toArchive } = partitionMemories(memories)
      for (const m of toArchive) {
        db.prepare(`INSERT INTO events (agent_id, type, summary) VALUES (?, 'memory_archived', ?)`)
          .run(m.agent_id, JSON.stringify({ key: m.key, value: m.value, retention: m.retention }))
        db.prepare('DELETE FROM agent_memory WHERE agent_id=? AND key=?').run(m.agent_id, m.key)
      }
      if (toArchive.length) console.log(`[ebbinghaus] startup sweep: archived ${toArchive.length} faded memories`)
      else console.log('[ebbinghaus] startup sweep: all memories within retention threshold')
    }).catch(e => console.error('[ebbinghaus] startup sweep failed:', e.message))

    const serverConfig = JSON.parse(readFileSync(configPath, 'utf8'))
    startWorker(serverConfig)
  }

  if (hasCert) {
    const tlsOpts = { cert: readFileSync(certPath), key: readFileSync(keyPath) }
    createHttps(tlsOpts, app).listen(HTTPS_PORT, () => {
      console.log(`Majordomo server on https://localhost:${HTTPS_PORT}`)
      onReady()
    })
    // HTTP on PORT still serves the app (for local dev / curl)
    app.listen(PORT, () => console.log(`HTTP :${PORT} also available (local only)`))
  } else {
    app.listen(PORT, () => {
      console.log(`Majordomo server on http://localhost:${PORT} (no TLS cert found)`)
      onReady()
    })
  }
}

boot()
