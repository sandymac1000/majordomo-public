/**
 * telegram.js — Telegram Bot API send layer
 *
 * Sends messages to the user's Telegram chat.
 * Automatically splits messages > 4096 chars (Telegram's limit).
 * Uses MarkdownV2 with graceful fallback to plain text on parse error.
 */

const BASE = 'https://api.telegram.org'

function token()  { return process.env.TELEGRAM_BOT_TOKEN }
function chatId() { return process.env.TELEGRAM_CHAT_ID }

/**
 * Escape text for Telegram MarkdownV2.
 * Special chars: _ * [ ] ( ) ~ ` > # + - = | { } . !
 */
function escapeMarkdown(text) {
  return text.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, '\\$1')
}

/**
 * Split a long message into chunks at paragraph boundaries.
 */
export function chunk(text, maxLen = 4000) {
  if (text.length <= maxLen) return [text]
  const chunks = []
  let remaining = text
  while (remaining.length > 0) {
    if (remaining.length <= maxLen) { chunks.push(remaining); break }
    let cut = remaining.lastIndexOf('\n\n', maxLen)
    if (cut < 0) cut = remaining.lastIndexOf('\n', maxLen)
    if (cut < 0) cut = maxLen
    chunks.push(remaining.slice(0, cut).trim())
    remaining = remaining.slice(cut).trim()
  }
  return chunks
}

async function sendChunk(text) {
  if (!token() || !chatId()) {
    console.warn('Telegram: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set')
    return
  }

  // Try Markdown first, fall back to plain text
  for (const parse_mode of ['Markdown', null]) {
    const body = { chat_id: chatId(), text }
    if (parse_mode) body.parse_mode = parse_mode

    const r = await fetch(`${BASE}/bot${token()}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    })
    const d = await r.json()
    if (d.ok) return
    if (d.error_code === 400 && parse_mode) continue // retry without markdown
    throw new Error(`Telegram sendMessage failed: ${d.description}`)
  }
}

export async function sendTelegram(text) {
  if (!text) return
  const parts = chunk(String(text))
  for (let i = 0; i < parts.length; i++) {
    await sendChunk(i === 0 ? parts[i] : `(continued)\n${parts[i]}`)
  }
}

/**
 * Register the webhook URL with Telegram.
 * Called on server start so the bot always points at the current server.
 */
export async function setupTelegramWebhook(serverUrl) {
  if (!token()) return
  const webhookUrl = `${serverUrl}/webhook/telegram`
  const r = await fetch(`${BASE}/bot${token()}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: webhookUrl, allowed_updates: ['message'] }),
    signal: AbortSignal.timeout(10000),
  })
  const d = await r.json()
  if (d.ok) {
    console.log(`✅ Telegram webhook: ${webhookUrl}`)
  } else {
    console.warn(`⚠️  Telegram webhook setup failed: ${d.description}`)
  }
}

/**
 * Health check — returns true if bot token is valid.
 */
export async function telegramHealthCheck() {
  if (!token()) return { status: 'amber', detail: 'TELEGRAM_BOT_TOKEN not set' }
  try {
    const r = await fetch(`${BASE}/bot${token()}/getMe`, {
      signal: AbortSignal.timeout(5000),
    })
    const d = await r.json()
    if (!d.ok) return { status: 'red', detail: `Auth failed: ${d.description}` }
    return { status: 'green', detail: `@${d.result.username} connected` }
  } catch (e) {
    return { status: 'red', detail: `Unreachable: ${e.message}` }
  }
}
