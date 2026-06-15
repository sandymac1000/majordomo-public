import express from 'express'
import { runConcierge } from '../agents/concierge.js'
import { sendWhatsApp } from './whatsapp.js'
import { logEvent, addBudgetExtension, clearStickyAgent, getStickyAgent } from '../memory/db.js'

const router = express.Router()

router.post('/webhook/whatsapp', express.urlencoded({ extended: false }), async (req, res) => {
  const from = req.body.From
  const body = req.body.Body?.trim()

  console.log(`\n📱 WhatsApp from ${from}: ${body}`)

  // Respond immediately to Twilio (required within 5s)
  res.set('Content-Type', 'text/xml')
  res.send('<Response></Response>')

  if (!body) return

  // Budget extension command
  if (body.toLowerCase() === 'more') {
    addBudgetExtension(50000)
    await sendWhatsApp('✅ Budget extended by 50,000 tokens. Carry on.').catch(() => {})
    return
  }

  // Explicit reset — clear sticky agent
  if (body.toLowerCase() === 'md' || body.toLowerCase() === 'reset') {
    const was = getStickyAgent('whatsapp')
    clearStickyAgent('whatsapp')
    await sendWhatsApp(was ? `Back to MD. (was: ${was})` : 'Back to MD.').catch(() => {})
    return
  }

  // Log user message for threading
  logEvent('user', 'whatsapp', body, body)

  await sendWhatsApp('⏳').catch(() => {})

  const HEARTBEAT_MS    = 75_000
  const HARD_TIMEOUT_MS = 240_000

  const HEARTBEAT_MESSAGES = [
    '⏳ Still on it — proper research takes a minute or two…',
    '⏳ Sean\'s cogitating. Worth the wait.',
    '⏳ Still cooking… this one needs a bit more finaggling.',
    '⏳ Deep in it. Won\'t be long now.',
    '⏳ Grinding through the sources. Nearly there.',
  ]

  let heartbeatTimer
  let hardTimeoutTimer
  let done = false

  const heartbeatPromise = new Promise((_, reject) => {
    heartbeatTimer = setTimeout(async () => {
      if (done) return
      const msg = HEARTBEAT_MESSAGES[Math.floor(Math.random() * HEARTBEAT_MESSAGES.length)]
      await sendWhatsApp(msg).catch(() => {})
    }, HEARTBEAT_MS)

    hardTimeoutTimer = setTimeout(() => {
      if (done) return
      reject(new Error('Concierge timed out after 240s'))
    }, HARD_TIMEOUT_MS)
  })

  await Promise.race([
    runConcierge(body, { channel: 'whatsapp' }).finally(() => {
      done = true
      clearTimeout(heartbeatTimer)
      clearTimeout(hardTimeoutTimer)
    }),
    heartbeatPromise,
  ]).catch(async e => {
    done = true
    clearTimeout(heartbeatTimer)
    clearTimeout(hardTimeoutTimer)
    console.error('Concierge error (whatsapp):', e.message)
    await sendWhatsApp(`⚠️ Something went wrong: ${e.message}`).catch(() => {})
  })
})

export default router
