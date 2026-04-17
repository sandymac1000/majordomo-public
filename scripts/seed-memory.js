import { writeFact, writePreference } from '../src/memory/memory.js'
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const config = JSON.parse(readFileSync(join(__dirname, '../config/user.json')))

Object.entries(config.facts).forEach(([key, value]) => writeFact(key, value))
config.preferences.forEach(({ category, content }) => writePreference(category, content))

console.log('Memory seeded from config/user.json')
