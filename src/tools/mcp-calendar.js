#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { workSecretaryTools } from './work-secretary.js'

const server = new Server({ name: 'majordomo-calendar', version: '1.0.0' }, { capabilities: { tools: {} } })

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'get_today_events', description: "Get the user's Google Calendar events for today", inputSchema: { type: 'object', properties: {} } },
    { name: 'get_week_events', description: "Get the user's Google Calendar events for next 7 days", inputSchema: { type: 'object', properties: {} } },
    { name: 'get_recent_emails', description: "Get recent emails from the user's Gmail inbox", inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } } },
  ]
}))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params
  try {
    let result
    if (name === 'get_today_events') result = await workSecretaryTools.get_today()
    else if (name === 'get_week_events') result = await workSecretaryTools.get_week()
    else if (name === 'get_recent_emails') result = await workSecretaryTools.get_emails({ query: args?.query, limit: args?.limit })
    else throw new Error(`Unknown tool: ${name}`)
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
  } catch (err) {
    return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true }
  }
})

const transport = new StdioServerTransport()
await server.connect(transport)
