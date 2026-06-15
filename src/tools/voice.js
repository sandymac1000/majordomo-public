/**
 * voice.js — Voice note transcription via OpenAI Whisper
 *
 * Handles voice messages from WhatsApp and Telegram.
 * Transcribes audio → text → passes to concierge as normal message.
 *
 * Setup required:
 *   OPENAI_API_KEY in .env (Whisper only, no GPT needed)
 *   OR use whisper.cpp locally for fully offline transcription
 *
 * WhatsApp voice: Twilio sends MediaUrl0 + MediaContentType0 in webhook body
 * Telegram voice: message.voice.file_id → download via getFile API
 *
 * Requires GROQ_API_KEY in .env (preferred) or OPENAI_API_KEY as fallback.
 * Both webhooks are already wired — just add the key and voice works.
 */

import { dirname }       from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const GROQ_KEY   = () => process.env.GROQ_API_KEY
const OPENAI_KEY = () => process.env.OPENAI_API_KEY

// Groq is preferred (faster, free tier). Falls back to OpenAI if only that key is set.
function apiConfig() {
  if (GROQ_KEY()) return {
    url:   'https://api.groq.com/openai/v1/audio/transcriptions',
    key:   GROQ_KEY(),
    model: 'whisper-large-v3-turbo',
  }
  if (OPENAI_KEY()) return {
    url:   'https://api.openai.com/v1/audio/transcriptions',
    key:   OPENAI_KEY(),
    model: 'whisper-1',
  }
  throw new Error('No transcription API key set — add GROQ_API_KEY to .env')
}

/**
 * Transcribe an audio buffer via Groq Whisper (falls back to OpenAI).
 *
 * @param {Buffer} audioBuffer — raw audio bytes
 * @param {string} mimeType    — 'audio/ogg' | 'audio/mpeg' | 'audio/mp4' | 'audio/wav'
 * @param {string} filename    — suggested filename (affects format detection)
 * @returns {string} transcribed text
 */
export async function transcribeAudio(audioBuffer, mimeType = 'audio/ogg', filename = 'voice.ogg') {
  const { url, key, model } = apiConfig()

  const ext  = mimeType.split('/')[1]?.split(';')[0] || 'ogg'
  const form = new FormData()
  form.append('file', new Blob([audioBuffer], { type: mimeType }), `voice.${ext}`)
  form.append('model', model)
  form.append('language', 'en')
  form.append('response_format', 'text')

  const res = await fetch(url, {
    method:  'POST',
    headers: { Authorization: `Bearer ${key}` },
    body:    form,
    signal:  AbortSignal.timeout(30000),
  })

  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Whisper API error ${res.status}: ${err}`)
  }

  return (await res.text()).trim()
}

/**
 * Download and transcribe a Telegram voice message.
 * @param {string} fileId    — from message.voice.file_id
 * @param {string} botToken  — Telegram bot token
 */
export async function transcribeTelegramVoice(fileId, botToken) {
  // Get file path from Telegram
  const pathRes = await fetch(`https://api.telegram.org/bot${botToken}/getFile?file_id=${fileId}`)
  const pathData = await pathRes.json()
  if (!pathData.ok) throw new Error(`Telegram getFile failed: ${pathData.description}`)

  const filePath = pathData.result.file_path
  const audioRes = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`)
  if (!audioRes.ok) throw new Error(`Telegram file download failed: ${audioRes.status}`)

  const buffer = Buffer.from(await audioRes.arrayBuffer())
  return transcribeAudio(buffer, 'audio/ogg', 'voice.ogg')
}

/**
 * Download and transcribe a WhatsApp voice message.
 * @param {string} mediaUrl — from Twilio webhook MediaUrl0
 * @param {string} accountSid
 * @param {string} authToken
 */
export async function transcribeWhatsAppVoice(mediaUrl, accountSid, authToken) {
  const res = await fetch(mediaUrl, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
    },
  })
  if (!res.ok) throw new Error(`WhatsApp media download failed: ${res.status}`)

  const buffer = Buffer.from(await res.arrayBuffer())
  const mime   = res.headers.get('content-type') || 'audio/ogg'
  return transcribeAudio(buffer, mime, 'voice.ogg')
}

/*
 * ─────────────────────────────────────────────────────────────────────────────
 * WIRE-UP NOTES (not yet built — add OPENAI_API_KEY to .env first)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * In telegram-webhook.js, before the text check:
 *
 *   if (message.voice) {
 *     const text = await transcribeTelegramVoice(
 *       message.voice.file_id,
 *       process.env.TELEGRAM_BOT_TOKEN
 *     ).catch(e => { console.error('Voice transcription failed:', e.message); return null })
 *     if (text) {
 *       // treat transcribed text as a normal message
 *       logEvent('user', 'telegram_voice', text, text)
 *       await sendTelegram(`🎤 "${text}"`).catch(() => {}) // echo back so the user knows what was heard
 *       await runConcierge(text, { channel: 'telegram' })
 *     }
 *     return
 *   }
 *
 * In whatsapp-webhook.js, check for MediaUrl0:
 *
 *   if (req.body.MediaUrl0 && req.body.MediaContentType0?.startsWith('audio/')) {
 *     const text = await transcribeWhatsAppVoice(
 *       req.body.MediaUrl0,
 *       process.env.TWILIO_ACCOUNT_SID,
 *       process.env.TWILIO_AUTH_TOKEN
 *     ).catch(e => null)
 *     if (text) { ... route as normal message ... }
 *     return
 *   }
 *
 * Alternative: use whisper.cpp locally (no OpenAI key needed):
 *   brew install whisper-cpp
 *   In transcribeAudio: spawn whisper-cpp process instead of API call
 * ─────────────────────────────────────────────────────────────────────────────
 */
