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

  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Concierge timed out after 90s')), 90000)
  )

  await Promise.race([
    runConcierge(body, { channel: 'whatsapp' }),
    timeout,
  ]).catch(async e => {
    console.error('Concierge error (whatsapp):', e.message)
    await sendWhatsApp(`⚠️ Something went wrong: ${e.message}`).catch(() => {})
  })
})

export default router
