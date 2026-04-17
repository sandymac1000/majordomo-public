import twilio from 'twilio'
import 'dotenv/config'

const CHUNK_SIZE = 1500
const CHUNK_DELAY = 500

let client

function getClient() {
  client = client || twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  return client
}

function chunkMessage(text) {
  if (text.length <= CHUNK_SIZE) return [text]

  const chunks = []
  let remaining = text

  while (remaining.length > CHUNK_SIZE) {
    let splitAt = remaining.lastIndexOf('\n\n', CHUNK_SIZE)
    if (splitAt < CHUNK_SIZE * 0.5) splitAt = remaining.lastIndexOf('\n', CHUNK_SIZE)
    if (splitAt < CHUNK_SIZE * 0.5) splitAt = remaining.lastIndexOf(' ', CHUNK_SIZE)
    if (splitAt < 0) splitAt = CHUNK_SIZE
    chunks.push(remaining.slice(0, splitAt).trim())
    remaining = remaining.slice(splitAt).trim()
  }

  if (remaining.length > 0) chunks.push(remaining)
  return chunks
}

export async function sendWhatsApp(message) {
  const chunks = chunkMessage(message)
  const total = chunks.length

  for (let i = 0; i < total; i++) {
    const body = total > 1
      ? `${chunks[i]}\n\n_(${i + 1}/${total})_`
      : chunks[i]

    await getClient().messages.create({
      from: process.env.TWILIO_WHATSAPP_FROM,
      to: process.env.SANDY_WHATSAPP,
      body,
    })

    if (i < total - 1) {
      await new Promise(r => setTimeout(r, CHUNK_DELAY))
    }
  }
}
