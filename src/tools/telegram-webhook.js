/**
 * telegram-webhook.js — Telegram Bot webhook handler
 *
 * Receives messages from the user via Telegram.
 * Mirrors the WhatsApp webhook pattern exactly:
 *   - Immediate 200 response (Telegram requires this)
 *   - Budget extension on 'more'
 *   - Async concierge processing
 *   - Responds back on Telegram
 */

import express from 'express'
import { runConcierge }                     from '../agents/concierge.js'
import { sendTelegram }                     from './telegram.js'
import { logEvent, addBudgetExtension, clearStickyAgent, getStickyAgent } from '../memory/db.js'
import { classifyIntent }                   from '../agents/router.js'
import queue                                from '../memory/job-queue.js'
import { captureImage, downloadTelegramFile, captureUrl, isUrl } from './capture.js'
import { transcribeTelegramVoice }           from './voice.js'

const router = express.Router()

router.post('/webhook/telegram', express.json(), async (req, res) => {
  // Telegram requires immediate 200
  res.sendStatus(200)

  const message = req.body?.message
  if (!message) return

  const fromId  = message.chat?.id?.toString()

  // Only respond to the user's configured chat ID
  if (fromId !== process.env.TELEGRAM_CHAT_ID) {
    console.log(`Telegram: ignored message from unknown chat ${fromId}`)
    return
  }

  // ── Photo capture ──────────────────────────────────────────────────────────
  if (message.photo?.length) {
    const caption = message.caption?.trim() || ''
    console.log(`\n📸 Telegram photo${caption ? ` + caption: "${caption}"` : ''}`)
    await sendTelegram('📸 Processing…').catch(() => {})
    try {
      // Telegram sends multiple sizes — use the largest (last in array)
      const largest  = message.photo[message.photo.length - 1]
      const { buffer, mime } = await downloadTelegramFile(largest.file_id, process.env.TELEGRAM_BOT_TOKEN)
      const result   = await captureImage(buffer, mime, caption)
      const entityNote = result.entities.length ? ` → ${result.entities.join(', ')}` : ''
      await sendTelegram(`✅ Captured: *${result.title}*${entityNote}\n\`${result.path}\``).catch(() => {})
      logEvent('user', 'telegram_photo', result.path, caption || 'photo capture')

      // Pass extracted content to concierge so it can act on it immediately.
      // MD gets the full text — no vault indexing delay, no "use that" confusion.
      const conciergeMsg = [
        `[Photo captured → ${result.path}]`,
        `Title: ${result.title}`,
        result.summary ? `Summary: ${result.summary}` : '',
        result.keyPoints?.length ? `Key points:\n${result.keyPoints.map(p => `- ${p}`).join('\n')}` : '',
        caption ? `\nthe user's instruction: "${caption}"` : '',
      ].filter(Boolean).join('\n')

      await runConcierge(conciergeMsg, { channel: 'telegram' }).catch(async e => {
        console.error('Concierge after capture failed:', e.message)
      })
    } catch (e) {
      console.error('Photo capture failed:', e.message)
      await sendTelegram(`⚠️ Capture failed: ${e.message}`).catch(() => {})
    }
    return
  }

  // ── Voice note ─────────────────────────────────────────────────────────────
  if (message.voice) {
    console.log('\n🎤 Telegram voice note')
    await sendTelegram('🎤 Transcribing…').catch(() => {})
    try {
      const text = await transcribeTelegramVoice(message.voice.file_id, process.env.TELEGRAM_BOT_TOKEN)
      logEvent('user', 'telegram_voice', text, text)
      await sendTelegram(`🎤 _"${text}"_`).catch(() => {})
      // Route transcription through concierge as a normal message
      await runConcierge(text, { channel: 'telegram' }).catch(async e => {
        await sendTelegram(`⚠️ Something went wrong: ${e.message}`).catch(() => {})
      })
    } catch (e) {
      console.error('Voice transcription failed:', e.message)
      await sendTelegram(`⚠️ Voice failed: ${e.message}`).catch(() => {})
    }
    return
  }

  // ── Text message ───────────────────────────────────────────────────────────
  if (!message.text) return
  const text = message.text.trim()

  console.log(`\n📱 Telegram from ${fromId}: ${text}`)

  // Budget extension command
  if (text.toLowerCase() === 'more') {
    addBudgetExtension(50000)
    await sendTelegram('✅ Budget extended by 50,000 tokens. Carry on.').catch(() => {})
    return
  }

  // Explicit reset — clear sticky agent, back to MD
  if (text.toLowerCase() === 'md' || text.toLowerCase() === 'reset') {
    const was = getStickyAgent('telegram')
    clearStickyAgent('telegram')
    await sendTelegram(was ? `Back to MD. (was: ${was})` : 'Back to MD.').catch(() => {})
    return
  }

  // ── URL capture ───────────────────────────────────────────────────────────
  // Bare URL (possibly with a caption on the next line) → capture to vault
  const lines      = text.split('\n').map(l => l.trim()).filter(Boolean)
  const urlLine    = lines.find(l => isUrl(l))
  const captionBit = lines.filter(l => !isUrl(l)).join(' ').trim()

  if (urlLine) {
    console.log(`\n🔗 Telegram URL: ${urlLine}${captionBit ? ` | caption: "${captionBit}"` : ''}`)
    await sendTelegram('🔗 Fetching…').catch(() => {})
    try {
      const result = await captureUrl(urlLine, captionBit)
      const folder = result.folder === 'Prompts' ? '📝 Prompts' : '📥 Inbox'
      const fetched = result.fetched ? '' : ' _(page not fetched — URL saved)_'
      await sendTelegram(`✅ ${folder}: *${result.title}*${fetched}\n\`${result.path}\``).catch(() => {})
      logEvent('user', 'telegram_url', result.path, urlLine)
    } catch (e) {
      console.error('URL capture failed:', e.message)
      await sendTelegram(`⚠️ Capture failed: ${e.message}`).catch(() => {})
    }
    return
  }

  logEvent('user', 'telegram', text, text)
  await sendTelegram('⏳').catch(() => {})

  // Classify intent with local-linda (zero API tokens), then enqueue.
  // Worker executes and sends result when done — no timeout needed here.
  const stickyAgent = getStickyAgent('telegram')
  const jobType = await classifyIntent(text, { stickyAgent }).catch(() => 'concierge')
  queue.enqueue(jobType, { message: text }, 'telegram')
  console.log(`[telegram] enqueued job type=${jobType} message="${text.slice(0, 40)}"`)

})

export default router
