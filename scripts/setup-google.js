#!/usr/bin/env node
import '../load-env.js'
import { google } from 'googleapis'
import { createServer } from 'http'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'

const CREDENTIALS_PATH = join(homedir(), '.majordomo', 'credentials.json')
const TOKEN_PATH = join(homedir(), '.majordomo', 'token.json')

const { readFileSync } = await import('fs')
const credentials = JSON.parse(readFileSync(CREDENTIALS_PATH))
const { client_secret, client_id } = credentials.installed

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/tasks',
]

const auth = new google.auth.OAuth2(client_id, client_secret, 'http://localhost:3000')
const authUrl = auth.generateAuthUrl({ access_type: 'offline', scope: SCOPES, prompt: 'consent' })

console.log('\n🔐 Re-authorise Majordomo — new scopes: calendar write + Tasks\n')
console.log(authUrl + '\n')

const server = createServer(async (req, res) => {
  if (!req.url.startsWith('/')) return
  const code = new URL(req.url, 'http://localhost:3000').searchParams.get('code')
  if (!code) return
  res.end('<h2 style="font-family:Georgia">Majordomo authorised. You can close this tab.</h2>')
  server.close()
  try {
    const { tokens } = await auth.getToken(code)
    auth.setCredentials(tokens)
    writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2))
    console.log('✅ Token saved to ~/.majordomo/token.json')
    console.log('Scopes:', tokens.scope)
    process.exit(0)
  } catch (err) {
    console.error('❌ Error:', err.message)
    process.exit(1)
  }
}).listen(3000)
