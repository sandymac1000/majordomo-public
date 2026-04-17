#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { workSecretaryTools } from './work-secretary.js'
import { getDailySummary, getWorkouts, getBodyMeasurement } from './whoop.js'
import express from 'express'
import { writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'

const app = express()
app.use(express.json())

app.post('/mcp', async (req, res) => {
  const server = new Server({ name: 'majordomo-tools', version: '1.0.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: 'get_today_events', description: "Get Sandy's Google Calendar events for today", inputSchema: { type: 'object', properties: {} } },
      { name: 'get_week_events', description: "Get Sandy's Google Calendar events for next 7 days", inputSchema: { type: 'object', properties: {} } },
      { name: 'get_recent_emails', description: "Get recent emails from Sandy's Gmail inbox", inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } } },
      { name: 'get_whoop_daily', description: "Get Sandy's Whoop recovery, sleep and strain data for today", inputSchema: { type: 'object', properties: {} } },
      { name: 'get_whoop_workouts', description: "Get Sandy's recent Whoop workout history", inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Number of workouts to return, default 5' } } } },
      { name: 'get_whoop_body', description: "Get Sandy's body measurements from Whoop", inputSchema: { type: 'object', properties: {} } },
      { name: 'write_file', description: 'Write a markdown document to the outputs folder on the Mac Mini. Use for training plans, meeting notes, health summaries, any document Sandy should be able to download.', inputSchema: { type: 'object', properties: { filename: { type: 'string', description: 'filename without path, e.g. achilles-protocol.md' }, content: { type: 'string', description: 'markdown content' } }, required: ['filename', 'content'] } },
    ]
  }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params
    try {
      let result
      if (name === 'get_today_events') result = await workSecretaryTools.get_today()
      else if (name === 'get_week_events') result = await workSecretaryTools.get_week()
      else if (name === 'get_recent_emails') result = await workSecretaryTools.get_emails({ query: args?.query, limit: args?.limit })
      else if (name === 'get_whoop_daily') result = await getDailySummary()
      else if (name === 'get_whoop_workouts') result = await getWorkouts(args?.limit || 5)
      else if (name === 'get_whoop_body') result = await getBodyMeasurement()
      else if (name === 'write_file') {
        const outputDir = join(process.cwd(), 'outputs')
        mkdirSync(outputDir, { recursive: true })
        const filepath = join(outputDir, args.filename)
        writeFileSync(filepath, args.content)
        result = { success: true, path: filepath, url: `http://localhost:3002/outputs/${args.filename}` }
      }
      else throw new Error(`Unknown tool: ${name}`)
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true }
    }
  })

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
})

app.use('/outputs', express.static(join(process.cwd(), 'outputs')))

const PORT = 3002
app.listen(PORT, () => console.log(`MCP server on http://localhost:${PORT}/mcp`))
