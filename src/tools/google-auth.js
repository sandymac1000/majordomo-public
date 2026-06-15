import { google } from 'googleapis'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { createServer } from 'http'
import { join } from 'path'
import { homedir } from 'os'

const CONFIG = join(homedir(), '.majordomo')
const CREDENTIALS_PATH = join(CONFIG, 'credentials.json')
const TOKEN_PATH = join(CONFIG, 'token.json')

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/tasks',
]

export function getAuthClient() {
  const credentials = JSON.parse(readFileSync(CREDENTIALS_PATH))
  const { client_secret, client_id } = credentials.installed
  return new google.auth.OAuth2(client_id, client_secret, 'http://localhost:3000')
}

export async function authorize() {
  const auth = getAuthClient()
  if (existsSync(TOKEN_PATH)) {
    const token = JSON.parse(readFileSync(TOKEN_PATH))
    auth.setCredentials(token)
    return auth
  }
  return getNewToken(auth)
}

function getNewToken(auth) {
  return new Promise((resolve, reject) => {
    const authUrl = auth.generateAuthUrl({ access_type: 'offline', scope: SCOPES })
    console.log('\n🔐 Authorise Majordomo to access your Google account:')
    console.log('\n' + authUrl + '\n')

    const server = createServer(async (req, res) => {
      if (!req.url.startsWith('/')) return
      const code = new URL(req.url, 'http://localhost:3000').searchParams.get('code')
      if (!code) return
      res.end('<h2 style="font-family:Georgia">Majordomo authorised. You can close this tab.</h2>')
      server.close()
      try {
        const { tokens } = await auth.getToken(code)
        auth.setCredentials(tokens)
        writeFileSync(TOKEN_PATH, JSON.stringify(tokens))
        console.log('✅ Token saved to ~/.majordomo/token.json')
        resolve(auth)
      } catch (err) {
        reject(err)
      }
    }).listen(3000)
  })
}
