import WriteTab from './WriteTab.jsx'
import WorkTab from './WorkTab.jsx'
import { useState, useEffect, useRef } from 'react'

// ── Markdown renderer ────────────────────────────────────────────────────────
function Md({ text }) {
  const lines = text.split('\n')
  return (
    <div>
      {lines.map((line, i) => {
        // Bold
        const parts = line.split(/(\*\*[^*]+\*\*)/)
        const rendered = parts.map((p, j) =>
          p.startsWith('**') && p.endsWith('**')
            ? <strong key={j}>{p.slice(2, -2)}</strong>
            : p
        )
        if (line.startsWith('- ') || line.startsWith('• ')) {
          return <div key={i} style={{ paddingLeft: '1rem', marginBottom: '2px' }}>· {rendered.slice(1)}</div>
        }
        if (line.trim() === '') return <div key={i} style={{ height: '0.5rem' }} />
        return <div key={i} style={{ marginBottom: '2px' }}>{rendered}</div>
      })}
    </div>
  )
}

// ── Palette ──────────────────────────────────────────────────────────────────
const C = {
  ink:       '#1A1A14',
  cream:     '#FFFEF7',
  surface:   '#F7F5EE',
  border:    '#E8E6DC',
  muted:     '#888780',
  amber:     '#FAC775',
  amberDeep: '#BA7517',
  green:     '#1D9E75',
  red:       '#C0392B',
  white:     '#FFFFFF',
}

const AGENTS = [
  { id: 'concierge',         label: 'Concierge',         initial: 'C',  color: '#BA7517', bg: '#FAEEDA', text: '#633806' },
  { id: 'work_secretary',    label: 'Work Secretary',    initial: 'W',  color: '#1D9E75', bg: '#E1F5EE', text: '#085041' },
  { id: 'research_associate', label: 'Research Associate', initial: 'R', color: '#378ADD', bg: '#E6F1FB', text: '#0C447C' },
  { id: 'mind_coach',        label: 'Mind Coach',        initial: 'MC', color: '#639922', bg: '#EAF3DE', text: '#27500A' },
  { id: 'media',             label: 'Media',             initial: 'M',  color: '#7F77DD', bg: '#EEEDFE', text: '#3C3489' },
]

const TABS = ['Dashboard', 'Media', 'Work', 'Write', 'Log', 'System']

const STATUS_COLOR = { green: C.green, amber: C.amberDeep, red: C.red }
const STATUS_BG    = { green: '#EAF3DE', amber: '#FAEEDA', red: '#FAE9E8' }

// ── Shared styles ─────────────────────────────────────────────────────────────
const card = {
  background: C.white, border: `1px solid ${C.border}`,
  borderRadius: '12px', padding: '1.5rem',
}

const sectionLabel = {
  fontFamily: "'DM Sans', sans-serif", fontSize: '11px',
  textTransform: 'uppercase', letterSpacing: '0.15em',
  color: C.muted, fontWeight: 600, marginBottom: '0.75rem',
}

const monoSm = {
  fontFamily: "'JetBrains Mono', monospace", fontSize: '13px', color: C.muted,
}

// ── Status dot ────────────────────────────────────────────────────────────────
function StatusDot({ status }) {
  return (
    <span style={{
      display: 'inline-block', width: 10, height: 10, borderRadius: '50%',
      background: STATUS_COLOR[status] || C.muted, flexShrink: 0,
      boxShadow: status === 'green' ? `0 0 6px ${C.green}88` : 'none',
    }} />
  )
}

// ── Dashboard tab ─────────────────────────────────────────────────────────────
function Dashboard({ budget }) {
  const [status, setStatus]     = useState([])
  const [loading, setLoading]   = useState(true)
  const [lastPoll, setLastPoll] = useState(null)

  const poll = async () => {
    try {
      const r = await fetch('/api/status')
      const d = await r.json()
      setStatus(d)
      setLastPoll(new Date())
    } catch { /* server may be starting */ }
    finally { setLoading(false) }
  }

  useEffect(() => {
    poll()
    const id = setInterval(poll, 30000)
    return () => clearInterval(id)
  }, [])

  const groups = [
    { label: 'Infrastructure',  keys: ['Obsidian API', 'SQLite'] },
    { label: 'Auth & OAuth',    keys: ['Google OAuth'] },
    { label: 'Channels',        keys: ['WhatsApp / Twilio', 'Telegram Bot', 'Morning Brief (cron)'] },
    { label: 'Budget',          keys: ['Token Budget'] },
  ]

  const byLabel = Object.fromEntries(status.map(s => [s.label, s]))
  const pct = budget ? Math.min(Math.round(budget.total_used / (budget.effective_limit || budget.daily_limit) * 100), 100) : 0
  const barColor = pct > 90 ? C.red : pct > 75 ? C.amberDeep : C.green

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: 'auto 1fr', gap: '1.5rem', height: 'calc(100vh - 180px)' }}>
      {/* Status board */}
      <div style={{ gridColumn: '1 / -1' }}>
        <div style={sectionLabel}>System Status</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1rem' }}>
          {groups.map(g => (
            <div key={g.label} style={{ ...card, padding: '1.25rem' }}>
              <div style={{ ...sectionLabel, marginBottom: '0.75rem' }}>{g.label}</div>
              {loading
                ? <div style={{ color: C.muted, fontSize: '14px' }}>Polling…</div>
                : g.keys.map(k => {
                    const s = byLabel[k]
                    if (!s) return null
                    return (
                      <div key={k} style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px' }}>
                        <StatusDot status={s.status} />
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: '15px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600, color: C.ink }}>{k}</div>
                          <div style={{ ...monoSm, fontSize: '12px' }}>{s.detail}</div>
                        </div>
                      </div>
                    )
                  })
              }
            </div>
          ))}
        </div>
        {lastPoll && (
          <div style={{ ...monoSm, fontSize: '12px', marginTop: '0.5rem', textAlign: 'right' }}>
            Last polled {lastPoll.toLocaleTimeString()} · refreshes every 30s
          </div>
        )}
      </div>

      {/* Chat panel split */}
      <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem', minHeight: 0 }}>
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: '0.75rem', overflowY: 'auto' }}>
          <div style={sectionLabel}>Recent Exchanges</div>
          <ChatHistory />
        </div>
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: '0.75rem', minHeight: 0 }}>
          <div style={sectionLabel}>Concierge — Live</div>
          <DashboardChat />
        </div>
      </div>
    </div>
  )
}

// ── Chat History (left panel) ─────────────────────────────────────────────────
function ChatHistory() {
  const [history, setHistory] = useState([])

  useEffect(() => {
    fetch('/api/chat/history').then(r => r.json()).then(rows => {
      setHistory(rows.reverse())
    }).catch(() => {})
  }, [])

  if (history.length === 0) return (
    <div style={{ color: C.muted, fontFamily: 'Georgia, serif', fontSize: '16px', fontStyle: 'italic' }}>
      No previous exchanges yet.
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', overflowY: 'auto' }}>
      {history.map((e, i) => (
        <div key={i} style={{ borderBottom: `1px solid ${C.border}`, paddingBottom: '0.75rem' }}>
          <div style={{ ...monoSm, fontSize: '11px', marginBottom: '4px' }}>{e.created_at} · {e.agent_id}</div>
          <div style={{ fontFamily: 'Georgia, serif', fontSize: '15px', color: C.ink, lineHeight: 1.6 }}>
            {e.summary}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── Dashboard chat panel ─────────────────────────────────────────────────────
function DashboardChat() {
  const [messages, setMessages] = useState([])
  const [input, setInput]       = useState('')
  const [loading, setLoading]   = useState(false)
  const endRef = useRef(null)

  useEffect(() => {
    fetch('/api/chat/history').then(r => r.json()).then(rows => {
      const hist = rows.flatMap(r => [
        { role: 'user', text: r.summary?.split(' → ')?.[0] || '' },
        { role: 'agent', text: r.summary?.split(' → ')?.[1] || r.summary || '' },
      ]).filter(m => m.text)
      if (hist.length === 0) {
        setMessages([{ role: 'agent', text: 'Good day. Majordomo is online. What do you need?' }])
      } else {
        setMessages(hist)
      }
    }).catch(() => {
      setMessages([{ role: 'agent', text: 'Good day. Majordomo is online. What do you need?' }])
    })
  }, [])

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  const send = async () => {
    if (!input.trim() || loading) return
    const msg = input.trim()
    setInput('')
    setMessages(m => [...m, { role: 'user', text: msg }])
    setLoading(true)
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg, agent: 'concierge' }),
      })
      const d = await r.json()
      setMessages(m => [...m, { role: 'agent', text: d.response }])
    } catch { setMessages(m => [...m, { role: 'agent', text: 'Connection error.' }]) }
    setLoading(false)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '1rem' }}>
      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.75rem', paddingRight: '4px' }}>
        {messages.map((m, i) => (
          <div key={i} style={m.role === 'user' ? {
            alignSelf: 'flex-end', background: C.ink, color: C.cream,
            padding: '10px 16px', borderRadius: '12px 12px 2px 12px',
            fontFamily: "'DM Sans', sans-serif", fontSize: '17px', lineHeight: 1.5, maxWidth: '70%',
          } : {
            alignSelf: 'flex-start', background: C.surface, border: `1px solid ${C.border}`,
            padding: '12px 18px', borderRadius: '2px 12px 12px 12px',
            fontFamily: 'Georgia, serif', fontSize: '18px', lineHeight: 1.7, maxWidth: '80%',
            color: '#2A2A20', 
          }}><Md text={m.text} /></div>
        ))}
        {loading && <div style={{ color: C.muted, fontStyle: 'italic', fontFamily: 'Georgia, serif', fontSize: '17px' }}>Concierge is thinking…</div>}
        <div ref={endRef} />
      </div>
      <div style={{ display: 'flex', gap: '10px' }}>
        <input
          style={{
            flex: 1, padding: '13px 16px', fontSize: '17px',
            fontFamily: 'Georgia, serif', border: `1.5px solid ${C.border}`,
            borderRadius: '10px', background: C.white, color: C.ink, outline: 'none',
          }}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && send()}
          placeholder="Ask Majordomo…"
        />
        <button onClick={send} disabled={loading} style={{
          padding: '13px 22px', background: C.ink, color: C.amber,
          border: 'none', borderRadius: '10px', fontSize: '17px',
          fontFamily: "'DM Sans', sans-serif", fontWeight: 600, cursor: 'pointer',
        }}>{loading ? '…' : 'Send →'}</button>
      </div>
    </div>
  )
}

// ── Full Chat tab ─────────────────────────────────────────────────────────────
function ChatConsole() {
  const [agent, setAgent]       = useState(AGENTS[0])
  const [messages, setMessages] = useState([
    { role: 'agent', text: 'Majordomo online. Select an agent and send a message.' }
  ])
  const [input, setInput]   = useState('')
  const [loading, setLoading] = useState(false)
  const endRef = useRef(null)

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  const send = async () => {
    if (!input.trim() || loading) return
    const msg = input.trim()
    setInput('')
    setMessages(m => [...m, { role: 'user', text: msg }])
    setLoading(true)
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg, agent: agent.id }),
      })
      const d = await r.json()
      setMessages(m => [...m, { role: 'agent', text: d.response }])
    } catch {
      setMessages(m => [...m, { role: 'agent', text: 'Connection error.' }])
    }
    setLoading(false)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '1rem' }}>
      {/* Agent selector */}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {AGENTS.map(a => (
          <button key={a.id} onClick={() => setAgent(a)} style={{
            padding: '8px 16px', borderRadius: '8px', border: `2px solid ${agent.id === a.id ? a.color : C.border}`,
            background: agent.id === a.id ? a.bg : C.white, color: agent.id === a.id ? a.text : C.muted,
            fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: '15px', cursor: 'pointer',
            transition: 'all 0.15s',
          }}>{a.label}</button>
        ))}
      </div>

      {/* Messages */}
      <div style={{ ...card, flex: 1, display: 'flex', flexDirection: 'column', gap: '1rem', overflowY: 'auto', minHeight: 0 }}>
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {messages.map((m, i) => (
            <div key={i} style={m.role === 'user' ? {
              alignSelf: 'flex-end', background: C.ink, color: C.cream,
              padding: '12px 18px', borderRadius: '12px 12px 2px 12px',
              fontFamily: "'DM Sans', sans-serif", fontSize: '17px', lineHeight: 1.5, maxWidth: '70%',
            } : {
              alignSelf: 'flex-start', background: C.surface, border: `1px solid ${C.border}`,
              padding: '16px 20px', borderRadius: '2px 12px 12px 12px',
              fontFamily: 'Georgia, serif', fontSize: '18px', lineHeight: 1.7, maxWidth: '80%', color: '#2A2A20',
              
            }}>
              {m.text}
            </div>
          ))}
          {loading && (
            <div style={{ color: C.muted, fontStyle: 'italic', fontFamily: 'Georgia, serif', fontSize: '17px' }}>
              {agent.label} is thinking…
            </div>
          )}
          <div ref={endRef} />
        </div>

        <div style={{ display: 'flex', gap: '12px' }}>
          <input
            style={{
              flex: 1, padding: '14px 18px', fontSize: '17px',
              fontFamily: 'Georgia, serif', border: `1.5px solid ${C.border}`,
              borderRadius: '10px', background: C.white, color: C.ink, outline: 'none',
            }}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && send()}
            placeholder={`Message ${agent.label}…`}
          />
          <button onClick={send} disabled={loading} style={{
            padding: '14px 24px', background: C.ink, color: C.amber,
            border: 'none', borderRadius: '10px', fontSize: '17px',
            fontFamily: "'DM Sans', sans-serif", fontWeight: 600, cursor: 'pointer',
          }}>
            {loading ? '…' : 'Send →'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Media tab ─────────────────────────────────────────────────────────────────
function timeAgo(dateStr) {
  if (!dateStr) return ''
  const diff = Date.now() - new Date(dateStr).getTime()
  const h = Math.floor(diff / 3600000)
  const m = Math.floor(diff / 60000)
  if (m < 60)  return `${m}m`
  if (h < 24)  return `${h}h`
  return `${Math.floor(h / 24)}d`
}

function PickCard({ item, rank }) {
  return (
    <div style={{
      padding: '1rem 1.1rem',
      borderBottom: `1px solid ${C.border}`,
      display: 'flex', gap: '0.75rem', alignItems: 'flex-start',
    }}>
      <div style={{
        fontFamily: "'JetBrains Mono', monospace", fontSize: '13px',
        color: C.muted, flexShrink: 0, paddingTop: '2px', minWidth: '18px',
      }}>{rank}</div>
      <div>
        <a href={item.link} target="_blank" rel="noreferrer" style={{
          fontSize: '16px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
          color: C.ink, textDecoration: 'none', lineHeight: 1.4,
          display: 'block', marginBottom: '3px',
        }}
          onMouseEnter={e => e.target.style.color = C.amberDeep}
          onMouseLeave={e => e.target.style.color = C.ink}
        >{item.title}</a>
        <div style={{ ...monoSm, fontSize: '12px', marginBottom: '4px' }}>
          {item.feedTitle}
          {item.pubDate && <span style={{ marginLeft: '6px', opacity: 0.7 }}>· {timeAgo(item.pubDate)}</span>}
        </div>
        <div style={{ fontSize: '14px', fontFamily: 'Georgia, serif', color: '#4A4A40', lineHeight: 1.5 }}>
          {item.why}
        </div>
      </div>
    </div>
  )
}

function NewFindCard({ item }) {
  if (!item) return null
  return (
    <div style={{
      background: '#FAEEDA', border: `1.5px solid ${C.amber}`,
      borderRadius: '10px', padding: '1.1rem 1.25rem',
    }}>
      <div style={{
        fontFamily: "'DM Sans', sans-serif", fontSize: '11px',
        textTransform: 'uppercase', letterSpacing: '0.15em',
        color: C.amberDeep, fontWeight: 700, marginBottom: '0.6rem',
      }}>✦ New Find</div>
      <a href={item.link} target="_blank" rel="noreferrer" style={{
        fontSize: '16px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
        color: C.ink, textDecoration: 'none', lineHeight: 1.4,
        display: 'block', marginBottom: '4px',
      }}
        onMouseEnter={e => e.target.style.color = C.amberDeep}
        onMouseLeave={e => e.target.style.color = C.ink}
      >{item.title}</a>
      <div style={{ ...monoSm, fontSize: '12px', marginBottom: '6px' }}>
        {item.feedTitle}
        {item.pubDate && <span style={{ marginLeft: '6px', opacity: 0.7 }}>· {timeAgo(item.pubDate)}</span>}
      </div>
      <div style={{ fontSize: '14px', fontFamily: 'Georgia, serif', color: '#4A4A40', lineHeight: 1.5 }}>
        {item.why}
      </div>
    </div>
  )
}

function MediaTab({ data, setData, loading, setLoading, error, setError }) {
  const [filter, setFilter] = useState('')

  const load = async (force = false) => {
    setLoading(true); setError(null)
    try {
      const param = force ? '?force=1' : '?stale_ok=1'
      const r = await fetch(`/api/media/digest${param}`)
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setData(d)
    } catch (e) { setError(e.message) }
    setLoading(false)
  }

  // Only fetch on first ever load — state lives in parent, survives tab switches
  useEffect(() => { if (!data && !loading) load(false) }, [])

  const allItems = data?.allItems || []
  const lc = filter.toLowerCase()
  const filtered = filter
    ? allItems.filter(i =>
        i.title?.toLowerCase().includes(lc) ||
        i.feedTitle?.toLowerCase().includes(lc) ||
        i.description?.toLowerCase().includes(lc)
      )
    : allItems

  if (loading) return (
    <div style={{ padding: '3rem', color: C.muted, fontFamily: 'Georgia, serif', fontSize: '18px', fontStyle: 'italic' }}>
      {data ? 'Fetching fresh digest — pulling feeds and ranking…' : 'Loading…'}
    </div>
  )

  if (error) return (
    <div style={{ padding: '2rem' }}>
      <div style={{ color: C.red, fontFamily: "'DM Sans', sans-serif", fontSize: '16px', marginBottom: '1rem' }}>
        {error}
      </div>
      <button onClick={() => load()} style={{
        padding: '12px 24px', background: C.ink, color: C.amber,
        border: 'none', borderRadius: '10px', cursor: 'pointer',
        fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: '16px',
      }}>Retry</button>
    </div>
  )

  if (!data) return (
    <div style={{ padding: '2rem', display: 'flex', flexDirection: 'column', gap: '1rem', alignItems: 'flex-start' }}>
      <div style={{ color: C.muted, fontFamily: 'Georgia, serif', fontSize: '18px' }}>
        No digest loaded yet.
      </div>
      <button onClick={() => load()} style={{
        padding: '12px 24px', background: C.ink, color: C.amber,
        border: 'none', borderRadius: '10px', cursor: 'pointer',
        fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: '16px',
      }}>Fetch Digest</button>
    </div>
  )

  const fetchedAt   = data.fetchedAt ? new Date(data.fetchedAt) : null
  const ageMin      = fetchedAt ? Math.round((Date.now() - fetchedAt) / 60000) : null
  const alsoWorth   = data.alsoWorthALook || []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>

      {/* Header row */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center' }}>
          <div style={{ ...monoSm, fontSize: '13px' }}>
            {data.totalFetched} items · {data.feedCount} feeds · last {data.hours}h
          </div>
          {fetchedAt && (
            <div style={{ ...monoSm, fontSize: '12px', opacity: 0.7 }}>
              {data.cached ? `cached ${ageMin}m ago` : `just fetched · ${fetchedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`}
            </div>
          )}
        </div>
        <button onClick={() => load(true)} style={{
          padding: '8px 18px', background: C.ink, color: C.amber,
          border: 'none', borderRadius: '8px', cursor: 'pointer',
          fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: '14px',
        }}>↺ Refresh</button>
      </div>

      {/* Top section — picks + new find */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 340px', gap: '1.5rem', alignItems: 'start' }}>

        {/* Top 5 picks */}
        <div style={{ ...card, padding: 0 }}>
          <div style={{ ...sectionLabel, padding: '1rem 1.25rem 0' }}>Top Picks</div>
          {(data.topItems || []).length === 0
            ? <div style={{ color: C.muted, padding: '1rem 1.25rem', fontFamily: 'Georgia, serif' }}>No picks returned.</div>
            : (data.topItems || []).map(item => (
                <PickCard key={item.rank} item={item} rank={item.rank} />
              ))
          }
        </div>

        {/* New find + also worth a look */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <NewFindCard item={data.newFind} />

          {alsoWorth.length > 0 && (
            <div style={{ ...card, padding: '1rem 1.25rem' }}>
              <div style={sectionLabel}>Also worth a look</div>
              {alsoWorth.map((t, i) => (
                <div key={i} style={{
                  fontSize: '14px', fontFamily: 'Georgia, serif', color: '#4A4A40',
                  lineHeight: 1.6, paddingLeft: '0.75rem', borderLeft: `2px solid ${C.border}`,
                  marginBottom: '6px',
                }}>{t}</div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Full feed */}
      <div style={{ ...card, padding: 0 }}>
        <div style={{ padding: '1rem 1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${C.border}` }}>
          <div style={sectionLabel}>All Items — {filtered.length}{filter ? ` of ${allItems.length}` : ''}</div>
          <input
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Filter by title, source…"
            style={{
              padding: '8px 14px', fontSize: '14px', fontFamily: "'DM Sans', sans-serif",
              border: `1.5px solid ${C.border}`, borderRadius: '8px',
              background: C.white, color: C.ink, outline: 'none', width: '240px',
            }}
          />
        </div>
        <div style={{ maxHeight: '60vh', overflowY: 'auto' }}>
          {filtered.length === 0
            ? <div style={{ padding: '1.5rem', color: C.muted, fontFamily: 'Georgia, serif' }}>
                {filter ? 'No items match that filter.' : 'No items.'}
              </div>
            : filtered.map((item, i) => (
                <div key={i} style={{
                  display: 'grid', gridTemplateColumns: '130px 1fr 40px',
                  gap: '0.75rem', alignItems: 'start',
                  padding: '10px 1.25rem',
                  borderBottom: `1px solid ${C.border}`,
                  background: i % 2 === 0 ? C.white : C.surface,
                }}>
                  <div style={{ ...monoSm, fontSize: '11px', color: C.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.feedTitle}
                  </div>
                  <a href={item.link} target="_blank" rel="noreferrer" style={{
                    fontSize: '14px', fontFamily: "'DM Sans', sans-serif", fontWeight: 500,
                    color: C.ink, textDecoration: 'none', lineHeight: 1.4,
                  }}
                    onMouseEnter={e => e.target.style.color = C.amberDeep}
                    onMouseLeave={e => e.target.style.color = C.ink}
                  >{item.title}</a>
                  <div style={{ ...monoSm, fontSize: '11px', textAlign: 'right', paddingTop: '2px' }}>
                    {timeAgo(item.pubDate)}
                  </div>
                </div>
              ))
          }
        </div>
      </div>

    </div>
  )
}

// ── Ingest tab ────────────────────────────────────────────────────────────────
function Ingest() {
  const [file, setFile]         = useState(null)
  const [agent, setAgent]       = useState(AGENTS[0])
  const [instruction, setInstruction] = useState('')
  const [dragging, setDragging] = useState(false)
  const [status, setStatus]     = useState(null)

  const onDrop = e => {
    e.preventDefault(); setDragging(false)
    const f = e.dataTransfer?.files?.[0] || e.target.files?.[0]
    if (f) setFile(f)
  }

  const submit = async () => {
    if (!file) return
    setStatus('Uploading…')
    const fd = new FormData()
    fd.append('file', file)
    fd.append('agent', agent.id)
    fd.append('instruction', instruction)
    try {
      const r = await fetch('/api/ingest', { method: 'POST', body: fd })
      const d = await r.json()
      setStatus(d.message || 'Done.')
      setFile(null); setInstruction('')
    } catch { setStatus('Upload failed — is server running?') }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: 'auto 1fr', gap: '1.5rem', height: 'calc(100vh - 180px)' }}>
      <div>
        <div style={sectionLabel}>Drop File</div>
        <div
          onDragOver={e => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => document.getElementById('fileInput').click()}
          style={{
            border: `2px dashed ${dragging ? C.amberDeep : C.border}`,
            borderRadius: '12px', padding: '3rem 2rem',
            textAlign: 'center', cursor: 'pointer',
            background: dragging ? '#FAEEDA' : C.surface,
            transition: 'all 0.2s',
          }}
        >
          <div style={{ fontSize: '40px', marginBottom: '1rem' }}>📄</div>
          <div style={{ fontSize: '18px', fontFamily: 'Georgia, serif', color: C.ink, marginBottom: '0.5rem' }}>
            {file ? file.name : 'Drop PDF, MD, or image here'}
          </div>
          <div style={{ ...monoSm }}>or click to browse</div>
          <input id="fileInput" type="file" accept=".pdf,.md,.png,.jpg,.jpeg" style={{ display: 'none' }} onChange={onDrop} />
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        <div>
          <div style={sectionLabel}>Route To Agent</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {AGENTS.map(a => (
              <button key={a.id} onClick={() => setAgent(a)} style={{
                padding: '8px 14px', borderRadius: '8px',
                border: `2px solid ${agent.id === a.id ? a.color : C.border}`,
                background: agent.id === a.id ? a.bg : C.white,
                color: agent.id === a.id ? a.text : C.muted,
                fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
                fontSize: '14px', cursor: 'pointer',
              }}>{a.label}</button>
            ))}
          </div>
        </div>

        <div>
          <div style={sectionLabel}>Instruction (optional)</div>
          <textarea
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            placeholder="e.g. This is the quarterly report — prep my notes for Tuesday"
            style={{
              width: '100%', minHeight: '100px', padding: '12px 16px',
              fontFamily: 'Georgia, serif', fontSize: '16px', lineHeight: 1.6,
              border: `1.5px solid ${C.border}`, borderRadius: '10px',
              background: C.white, color: C.ink, outline: 'none', resize: 'vertical',
              boxSizing: 'border-box',
            }}
          />
        </div>

        <button onClick={submit} disabled={!file} style={{
          padding: '14px 24px', background: file ? C.ink : C.border,
          color: file ? C.amber : C.muted, border: 'none', borderRadius: '10px',
          fontSize: '17px', fontFamily: "'DM Sans', sans-serif",
          fontWeight: 600, cursor: file ? 'pointer' : 'default',
          transition: 'all 0.2s',
        }}>
          Send to {agent.label} →
        </button>

        {status && (
          <div style={{ ...monoSm, fontSize: '14px', color: C.green }}>{status}</div>
        )}
      </div>
    </div>
  )
}

// ── Vault tab ─────────────────────────────────────────────────────────────────
function Vault() {
  const [query, setQuery]   = useState('')
  const [results, setResults] = useState([])
  const [note, setNote]     = useState(null)
  const [loading, setLoading] = useState(false)

  const search = async () => {
    if (!query.trim()) return
    setLoading(true); setNote(null)
    try {
      const r = await fetch(`/api/vault/search?q=${encodeURIComponent(query)}`)
      const d = await r.json()
      setResults(d.results || [])
    } catch { setResults([]) }
    setLoading(false)
  }

  const open = async (path) => {
    try {
      const r = await fetch(`/api/vault/note?path=${encodeURIComponent(path)}`)
      const d = await r.json()
      setNote({ path, content: d.content })
    } catch { setNote({ path, content: 'Could not load note.' }) }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '300px 1fr', gap: '1.5rem', height: '100%' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={sectionLabel}>Search Obsidian Vault</div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <input
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && search()}
            placeholder="Search notes…"
            style={{
              flex: 1, padding: '12px 14px', fontSize: '16px',
              fontFamily: 'Georgia, serif', border: `1.5px solid ${C.border}`,
              borderRadius: '8px', background: C.white, outline: 'none',
            }}
          />
          <button onClick={search} style={{
            padding: '12px 16px', background: C.ink, color: C.amber,
            border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '15px',
          }}>→</button>
        </div>

        <div style={{ overflowY: 'auto', flex: 1 }}>
          {loading && <div style={{ color: C.muted, fontSize: '15px' }}>Searching…</div>}
          {results.map((r, i) => (
            <div key={i} onClick={() => open(r.path)} style={{
              padding: '10px 12px', borderRadius: '8px', cursor: 'pointer',
              borderBottom: `1px solid ${C.border}`, marginBottom: '2px',
              background: note?.path === r.path ? C.surface : 'transparent',
              transition: 'background 0.1s',
            }}>
              <div style={{ fontSize: '15px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600, color: C.ink }}>
                {r.name || r.path?.split('/').pop()}
              </div>
              {r.excerpt && <div style={{ ...monoSm, fontSize: '12px', marginTop: '2px' }}>{r.excerpt}</div>}
            </div>
          ))}
          {!loading && results.length === 0 && query && (
            <div style={{ color: C.muted, fontSize: '15px' }}>No results.</div>
          )}
        </div>
      </div>

      <div style={{ ...card, overflowY: 'auto' }}>
        {note
          ? <>
              <div style={{ ...monoSm, marginBottom: '1rem' }}>{note.path}</div>
              <pre style={{ fontFamily: 'Georgia, serif', fontSize: '17px', lineHeight: 1.7, whiteSpace: 'pre-wrap', color: C.ink }}>
                {note.content}
              </pre>
            </>
          : <div style={{ color: C.muted, fontFamily: 'Georgia, serif', fontSize: '18px', padding: '2rem' }}>
              Search and select a note to read it here.
            </div>
        }
      </div>
    </div>
  )
}

// ── Research tab ──────────────────────────────────────────────────────────────
function Research() {
  const [topic, setTopic]   = useState('')
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)

  const run = async () => {
    if (!topic.trim()) return
    setLoading(true); setResult(null)
    try {
      const r = await fetch('/api/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic }),
      })
      const d = await r.json()
      setResult(d.result || d.message)
    } catch { setResult('Research failed — check server logs.') }
    setLoading(false)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', height: '100%' }}>
      <div>
        <div style={sectionLabel}>Research Associate</div>
        <div style={{ display: 'flex', gap: '12px' }}>
          <input
            value={topic} onChange={e => setTopic(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && run()}
            placeholder="Company, sector, or technology to research…"
            style={{
              flex: 1, padding: '14px 18px', fontSize: '18px',
              fontFamily: 'Georgia, serif', border: `1.5px solid ${C.border}`,
              borderRadius: '10px', background: C.white, color: C.ink, outline: 'none',
            }}
          />
          <button onClick={run} disabled={loading || !topic.trim()} style={{
            padding: '14px 28px', background: loading ? C.border : C.ink,
            color: loading ? C.muted : C.amber, border: 'none', borderRadius: '10px',
            fontSize: '17px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
            cursor: loading ? 'default' : 'pointer',
          }}>
            {loading ? 'Researching…' : 'Research →'}
          </button>
        </div>
      </div>

      {loading && (
        <div style={{ color: C.muted, fontFamily: 'Georgia, serif', fontSize: '18px', fontStyle: 'italic' }}>
          VC Associate is researching — this may take a minute…
        </div>
      )}

      {result && (
        <div style={{ ...card, flex: 1, overflowY: 'auto' }}>
          <pre style={{ fontFamily: 'Georgia, serif', fontSize: '17px', lineHeight: 1.8, whiteSpace: 'pre-wrap', color: C.ink }}>
            {result}
          </pre>
        </div>
      )}

      {!result && !loading && (
        <div style={{ ...card, color: C.muted, fontFamily: 'Georgia, serif', fontSize: '18px' }}>
          Enter a company, sector, or technology. The VC Associate will research and save to your Obsidian vault.
        </div>
      )}
    </div>
  )
}

// ── Log tab ───────────────────────────────────────────────────────────────────
function Log() {
  const [events, setEvents]   = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch('/api/log').then(r => r.json()).then(d => { setEvents(d); setLoading(false) })
      .catch(() => setLoading(false))
  }, [])

  const agentColor = id => AGENTS.find(a => a.id === id)?.color || C.muted

  return (
    <div>
      <div style={sectionLabel}>Event Log — All Agents & Channels</div>
      {loading && <div style={{ color: C.muted }}>Loading…</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        {events.map((e, i) => (
          <div key={i} style={{
            display: 'grid', gridTemplateColumns: '180px 130px 1fr',
            gap: '1rem', alignItems: 'start',
            padding: '12px 16px', borderRadius: '8px',
            background: i % 2 === 0 ? C.surface : C.white,
            borderLeft: `3px solid ${agentColor(e.agent_id)}`,
          }}>
            <div style={{ ...monoSm, fontSize: '13px' }}>{e.created_at}</div>
            <div style={{
              fontSize: '14px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
              color: agentColor(e.agent_id),
            }}>{e.agent_id}</div>
            <div style={{ fontSize: '16px', fontFamily: 'Georgia, serif', color: C.ink, lineHeight: 1.5 }}>
              <span style={{ color: C.muted, fontSize: '13px', marginRight: '8px' }}>[{e.type}]</span>
              {e.summary}
            </div>
          </div>
        ))}
        {!loading && events.length === 0 && (
          <div style={{ color: C.muted, fontFamily: 'Georgia, serif', fontSize: '18px', padding: '2rem 0' }}>
            No events yet.
          </div>
        )}
      </div>
    </div>
  )
}

// ── System tab (replaces Policy — adds soul file editor) ─────────────────────
function MemoryPanel() {
  const [memories, setMemories] = useState([])
  const [loading, setLoading]   = useState(true)
  const [reinforced, setReinforced] = useState({})

  useEffect(() => {
    fetch('/api/memory/fading')
      .then(r => r.json())
      .then(d => { setMemories(d.memories || []); setLoading(false) })
      .catch(() => setLoading(false))
  }, [])

  const reinforce = async (agent_id, key) => {
    await fetch('/api/memory/reinforce', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id, key })
    })
    setReinforced(r => ({ ...r, [`${agent_id}:${key}`] : true }))
    setMemories(m => m.filter(x => !(x.agent_id === agent_id && x.key === key)))
  }

  const retentionColour = r => r < 0.1 ? C.red : r < 0.2 ? '#E07B39' : C.muted

  if (loading) return null
  if (!memories.length) return (
    <div style={{ padding: '1rem 0', borderTop: `1px solid ${C.border}`, marginTop: '1.5rem' }}>
      <div style={{ ...sectionLabel, marginBottom: '0.5rem' }}>Memory</div>
      <div style={{ fontSize: '13px', color: C.muted, fontFamily: "'DM Sans', sans-serif" }}>
        Nothing fading — all memories healthy.
      </div>
    </div>
  )

  return (
    <div style={{ borderTop: `1px solid ${C.border}`, marginTop: '1.5rem', paddingTop: '1rem' }}>
      <div style={{ ...sectionLabel, marginBottom: '0.75rem' }}>
        Fading from memory
        <span style={{ marginLeft: '8px', fontSize: '11px', fontWeight: 400, color: C.muted }}>
          — {memories.length} item{memories.length !== 1 ? 's' : ''}. Click ↺ to restart the clock.
        </span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '260px', overflowY: 'auto' }}>
        {memories.map(m => {
          const pct = Math.round(m.retention * 100)
          return (
            <div key={`${m.agent_id}:${m.key}`} style={{
              display: 'flex', alignItems: 'center', gap: '10px',
              padding: '8px 12px', borderRadius: '8px',
              background: C.surface, border: `1px solid ${C.border}`,
              fontFamily: "'DM Sans', sans-serif",
            }}>
              {/* retention bar */}
              <div style={{ position: 'relative', width: '36px', height: '36px', flexShrink: 0 }}>
                <svg width="36" height="36" viewBox="0 0 36 36">
                  <circle cx="18" cy="18" r="14" fill="none" stroke={C.border} strokeWidth="3" />
                  <circle cx="18" cy="18" r="14" fill="none"
                    stroke={retentionColour(m.retention)} strokeWidth="3"
                    strokeDasharray={`${pct * 0.88} 88`}
                    strokeLinecap="round"
                    transform="rotate(-90 18 18)" />
                </svg>
                <div style={{
                  position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '9px', fontWeight: 700, color: retentionColour(m.retention),
                }}>{pct}%</div>
              </div>

              {/* content */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '12px', color: C.muted, marginBottom: '2px' }}>
                  {m.agent_id} · {m.days_since}d ago
                </div>
                <div style={{ fontSize: '13px', color: C.ink, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <span style={{ color: C.muted, marginRight: '6px' }}>{m.key}</span>
                  {typeof m.value === 'string' ? m.value.slice(0, 80) : JSON.stringify(m.value).slice(0, 80)}
                </div>
              </div>

              {/* reinforce button */}
              <button onClick={() => reinforce(m.agent_id, m.key)} title="Restart the clock" style={{
                flexShrink: 0, padding: '6px 10px', borderRadius: '6px',
                background: 'none', border: `1px solid ${C.border}`,
                cursor: 'pointer', fontSize: '16px', color: C.muted,
                fontFamily: "'DM Sans', sans-serif",
              }}>↺</button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function PromotionPanel() {
  const [candidates, setCandidates] = useState([])
  const [loading, setLoading]       = useState(true)
  const [editing, setEditing]       = useState({})  // id → text being edited

  const load = () => {
    fetch('/api/memory/promotions')
      .then(r => r.json())
      .then(d => { setCandidates(d.candidates || []); setLoading(false) })
      .catch(() => setLoading(false))
  }

  useEffect(() => { load() }, [])

  const accept = async (id) => {
    const text = editing[id] || undefined
    await fetch(`/api/memory/promotions/${id}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    setCandidates(c => c.filter(x => x.id !== id))
  }

  const reject = async (id) => {
    await fetch(`/api/memory/promotions/${id}/reject`, { method: 'POST' })
    setCandidates(c => c.filter(x => x.id !== id))
  }

  if (loading) return null
  if (!candidates.length) return (
    <div style={{ padding: '1rem 0', borderTop: `1px solid ${C.border}`, marginTop: '1.5rem' }}>
      <div style={{ ...sectionLabel, marginBottom: '0.5rem' }}>Learned behaviours</div>
      <div style={{ fontSize: '13px', color: C.muted, fontFamily: "'DM Sans', sans-serif" }}>
        No promotions pending.
      </div>
    </div>
  )

  const agentColour = a => ({
    'work-secretary': '#6B7FD7', mind_coach: '#C47FD0', research_associate: '#378ADD',
  }[a] || C.muted)

  return (
    <div style={{ borderTop: `1px solid ${C.border}`, marginTop: '1.5rem', paddingTop: '1rem' }}>
      <div style={{ ...sectionLabel, marginBottom: '4px' }}>
        Learned behaviours — pending promotion
      </div>
      <div style={{ fontSize: '12px', color: C.muted, fontFamily: "'DM Sans', sans-serif", marginBottom: '0.75rem' }}>
        These patterns have been reinforced enough to become character. Accept to promote to soul doc. Edit before accepting if needed.
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {candidates.map(c => (
          <div key={c.id} style={{
            padding: '10px 14px', borderRadius: '8px',
            background: C.surface, border: `1px solid ${C.border}`,
            fontFamily: "'DM Sans', sans-serif",
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
              <span style={{
                fontSize: '11px', fontWeight: 600, color: agentColour(c.agentId),
                background: agentColour(c.agentId) + '22', borderRadius: '4px',
                padding: '2px 7px',
              }}>{c.agentId}</span>
              <span style={{ fontSize: '11px', color: C.muted }}>
                reinforced {c.reinforced}× · stability {c.stability?.toFixed(1)}
              </span>
            </div>
            <textarea
              value={editing[c.id] ?? c.text}
              onChange={e => setEditing(ed => ({ ...ed, [c.id]: e.target.value }))}
              rows={2}
              style={{
                width: '100%', boxSizing: 'border-box',
                background: 'transparent', border: `1px solid ${C.border}`,
                borderRadius: '6px', padding: '6px 8px',
                fontSize: '13px', color: C.ink, fontFamily: "'DM Sans', sans-serif",
                resize: 'vertical',
              }}
            />
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
              <button onClick={() => accept(c.id)} style={{
                padding: '5px 14px', borderRadius: '6px', cursor: 'pointer',
                background: '#4CAF82', border: 'none', color: '#fff',
                fontSize: '12px', fontWeight: 600, fontFamily: "'DM Sans', sans-serif",
              }}>Promote to soul ↑</button>
              <button onClick={() => reject(c.id)} style={{
                padding: '5px 14px', borderRadius: '6px', cursor: 'pointer',
                background: 'none', border: `1px solid ${C.border}`, color: C.muted,
                fontSize: '12px', fontFamily: "'DM Sans', sans-serif",
              }}>Reject</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function ExternalAgentsPanel() {
  const [agents, setAgents] = useState(null)
  const [saving, setSaving] = useState({})

  const load = () =>
    fetch('/api/external-agents').then(r => r.json()).then(setAgents).catch(() => {})

  useEffect(() => { load() }, [])

  if (!agents) return <div style={{ color: C.muted, fontFamily: "'DM Sans', sans-serif", fontSize: '13px' }}>Loading…</div>

  const toggle = async (id, current) => {
    setSaving(s => ({ ...s, [id]: true }))
    await fetch(`/api/external-agents/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !current }),
    })
    await load()
    setSaving(s => ({ ...s, [id]: false }))
  }

  const LABELS = { 'grok-sean': 'Sean MOE (Grok reasoning)', 'grok-media': 'Media X signal (Grok fast)' }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={sectionLabel}>External Agents</div>
      {Object.entries(agents).map(([id, a]) => (
        <div key={id} style={{
          padding: '14px 16px', borderRadius: '10px',
          border: `1.5px solid ${a.enabled ? C.amberDeep : C.border}`,
          background: a.enabled ? '#FAEEDA' : C.surface,
          display: 'flex', alignItems: 'center', gap: '16px',
        }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontWeight: 700, fontSize: '14px', color: a.enabled ? C.amberDeep : C.ink }}>
              {LABELS[id] || id}
            </div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: '11px', color: C.muted, marginTop: '2px' }}>
              {a.model} · {a.provider}
            </div>
            <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: '12px', color: C.muted, marginTop: '4px' }}>
              Calls today: <strong style={{ color: a.calls_today >= a.max_calls_per_day ? C.red : C.ink }}>{a.calls_today}</strong> / {a.max_calls_per_day}
              {a.use_for?.length > 0 && <span style={{ marginLeft: '8px' }}>· {a.use_for.join(', ')}</span>}
            </div>
          </div>
          <button
            onClick={() => toggle(id, a.enabled)}
            disabled={saving[id]}
            style={{
              width: '52px', height: '28px', borderRadius: '14px', border: 'none', cursor: 'pointer',
              background: a.enabled ? C.amberDeep : C.border,
              position: 'relative', transition: 'background 0.2s', flexShrink: 0,
            }}
          >
            <span style={{
              position: 'absolute', top: '4px',
              left: a.enabled ? '26px' : '4px',
              width: '20px', height: '20px', borderRadius: '50%',
              background: '#fff', transition: 'left 0.15s',
              boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
            }} />
          </button>
        </div>
      ))}
      <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: '12px', color: C.muted, marginTop: '4px' }}>
        Toggles take effect on the next request — no restart needed.
      </div>
    </div>
  )
}

function TokenStatusPanel() {
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(true)

  const load = () => {
    setLoading(true)
    fetch('/api/system/token-status').then(r => r.json()).then(d => { setStatus(d); setLoading(false) }).catch(() => setLoading(false))
  }
  useEffect(load, [])

  const fmtExpiry = secs => {
    if (secs === null || secs === undefined) return '?'
    if (secs < 0) return 'EXPIRED'
    if (secs < 3600) return `${Math.round(secs / 60)}m`
    if (secs < 86400) return `${Math.round(secs / 3600)}h`
    return `${Math.round(secs / 86400)}d`
  }

  const dot = ok => (
    <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: ok ? '#4caf50' : '#e53935', marginRight: 6 }} />
  )

  if (loading) return <div style={{ fontSize: 13, color: C.muted }}>Checking tokens…</div>
  if (!status)  return <div style={{ fontSize: 13, color: C.muted }}>Token status unavailable</div>

  const providers = [
    { key: 'google', label: 'Google' },
  ]

  return (
    <div style={{ marginTop: '1rem' }}>
      <div style={{ ...sectionLabel, marginBottom: '0.5rem' }}>Token Health</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ color: C.muted, borderBottom: `1px solid ${C.border}` }}>
            <th style={{ textAlign: 'left', padding: '4px 8px', fontWeight: 500 }}>Provider</th>
            <th style={{ textAlign: 'left', padding: '4px 8px', fontWeight: 500 }}>Status</th>
            <th style={{ textAlign: 'left', padding: '4px 8px', fontWeight: 500 }}>Expires</th>
          </tr>
        </thead>
        <tbody>
          {providers.map(({ key, label }) => {
            const s = status[key] || {}
            const expired = s.expiresIn !== undefined && s.expiresIn !== null && s.expiresIn < 0
            return (
              <tr key={key} style={{ borderBottom: `1px solid ${C.border}` }}>
                <td style={{ padding: '6px 8px', fontWeight: 500 }}>{label}</td>
                <td style={{ padding: '6px 8px' }}>{dot(s.ok !== false && !expired)}{s.error || (expired ? 'Expired' : s.ok === false ? 'Error' : 'OK')}</td>
                <td style={{ padding: '6px 8px', color: expired ? C.red : C.muted }}>{fmtExpiry(s.expiresIn)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <button onClick={load} style={{ marginTop: 8, fontSize: 12, padding: '3px 8px', background: 'none', border: `1px solid ${C.border}`, borderRadius: 6, cursor: 'pointer', color: C.muted }}>↻ Refresh status</button>
    </div>
  )
}

function SystemTab() {
  const [subTab, setSubTab]     = useState('Souls')
  const [souls, setSouls]       = useState([])
  const [activeSoul, setActiveSoul] = useState(null)
  const [soulContent, setSoulContent] = useState('')
  const [soulSaved, setSoulSaved]     = useState(false)
  const [soulError, setSoulError]     = useState(null)
  const [restarting, setRestarting]       = useState(false)
  const [refreshing, setRefreshing]       = useState(false)
  const [refreshResult, setRefreshResult] = useState(null)

  const restart = async () => {
    if (!confirm('Restart the Majordomo server?')) return
    setRestarting(true)
    await fetch('/api/system/restart', { method: 'POST' }).catch(() => {})
    const poll = setInterval(async () => {
      try {
        await fetch('/api/status')
        clearInterval(poll)
        setRestarting(false)
        window.location.reload()
      } catch { /* still down */ }
    }, 1500)
  }

  const refreshTokens = async () => {
    setRefreshing(true); setRefreshResult(null)
    try {
      const r = await fetch('/api/system/refresh-tokens', { method: 'POST' })
      const d = await r.json()
      setRefreshResult(d.ok ? '✓ ' + (d.output || 'Tokens refreshed') : '✗ ' + d.error)
    } catch (e) { setRefreshResult('✗ ' + e.message) }
    setRefreshing(false)
    setTimeout(() => setRefreshResult(null), 6000)
  }

  useEffect(() => {
    fetch('/api/souls').then(r => r.json()).then(list => {
      setSouls(list)
      if (list.length) loadSoul(list[0])
    }).catch(() => {})
  }, [])

  const loadSoul = (name) => {
    setActiveSoul(name); setSoulSaved(false); setSoulError(null)
    fetch(`/api/souls/${name}`).then(r => r.json()).then(d => setSoulContent(d.content || '')).catch(() => {})
  }

  const saveSoul = async () => {
    setSoulError(null)
    try {
      await fetch(`/api/souls/${activeSoul}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: soulContent })
      })
      setSoulSaved(true); setTimeout(() => setSoulSaved(false), 2000)
    } catch (e) { setSoulError(e.message) }
  }

  const SOUL_NAMES = { concierge: 'MD', 'mind-coach': 'Freud', 'work-secretary': 'Linda', 'research-associate': 'Sean', media: 'Media' }

  if (subTab === 'Souls') return (
    <div style={{ overflowY: 'auto', maxHeight: 'calc(100vh - 160px)' }}>
    <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: '1.5rem' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <div style={sectionLabel}>Agents</div>
        {souls.map(s => (
          <button key={s} onClick={() => loadSoul(s)} style={{
            padding: '10px 12px', borderRadius: '8px', textAlign: 'left', cursor: 'pointer',
            background: activeSoul === s ? '#FAEEDA' : C.surface,
            border: `1.5px solid ${activeSoul === s ? C.amberDeep : C.border}`,
            fontFamily: "'DM Sans', sans-serif", fontWeight: activeSoul === s ? 700 : 500,
            fontSize: '14px', color: activeSoul === s ? C.amberDeep : C.ink,
          }}>
            {SOUL_NAMES[s] || s}
            <div style={{ fontSize: '11px', color: C.muted, fontWeight: 400 }}>{s}</div>
          </button>
        ))}
        <button onClick={() => setSubTab('External')} style={{
          marginTop: '1rem', padding: '8px 12px', background: 'none',
          border: `1px solid ${C.border}`, borderRadius: '8px', cursor: 'pointer',
          fontFamily: "'DM Sans', sans-serif", fontSize: '13px', color: C.muted,
        }}>⚡ External Agents</button>

        <button onClick={() => setSubTab('Policy')} style={{
          marginTop: '4px', padding: '8px 12px', background: 'none',
          border: `1px solid ${C.border}`, borderRadius: '8px', cursor: 'pointer',
          fontFamily: "'DM Sans', sans-serif", fontSize: '13px', color: C.muted,
        }}>→ Master Config</button>

        <button onClick={restart} disabled={restarting} style={{
          marginTop: '8px', padding: '8px 12px',
          background: restarting ? C.surface : 'none',
          border: `1px solid ${restarting ? C.amber : C.border}`,
          borderRadius: '8px', cursor: restarting ? 'default' : 'pointer',
          fontFamily: "'DM Sans', sans-serif", fontSize: '13px',
          color: restarting ? C.amber : C.red,
        }}>{restarting ? '⟳ Restarting…' : '↺ Restart server'}</button>

        <button onClick={refreshTokens} disabled={refreshing} style={{
          marginTop: '4px', padding: '8px 12px',
          background: 'none',
          border: `1px solid ${C.border}`,
          borderRadius: '8px', cursor: refreshing ? 'default' : 'pointer',
          fontFamily: "'DM Sans', sans-serif", fontSize: '13px',
          color: refreshing ? C.muted : C.ink,
        }}>{refreshing ? '⟳ Refreshing…' : '⟳ Refresh tokens'}</button>
        {refreshResult && <div style={{ fontSize: '11px', color: refreshResult.startsWith('✓') ? 'green' : C.red, marginTop: '4px', lineHeight: 1.3 }}>{refreshResult}</div>}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        {activeSoul && <div style={sectionLabel}>{SOUL_NAMES[activeSoul] || activeSoul} — soul file</div>}
        {!activeSoul && <TokenStatusPanel />}
        <textarea value={soulContent} onChange={e => setSoulContent(e.target.value)} style={{
          flex: 1, minHeight: '500px', padding: '1rem',
          fontFamily: "'JetBrains Mono', monospace", fontSize: '13px', lineHeight: 1.6,
          border: `1.5px solid ${C.border}`, borderRadius: '10px',
          background: '#1A1A14', color: '#FAC775', outline: 'none',
          resize: 'vertical', boxSizing: 'border-box', width: '100%',
        }} />
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <button onClick={saveSoul} style={{
            padding: '12px 24px', background: C.ink, color: C.amber,
            border: 'none', borderRadius: '10px', fontSize: '16px',
            fontFamily: "'DM Sans', sans-serif", fontWeight: 600, cursor: 'pointer',
          }}>Save Soul</button>
          {soulSaved && <span style={{ color: C.green, fontFamily: "'DM Sans', sans-serif" }}>✓ Saved — takes effect on next message</span>}
          {soulError && <span style={{ color: C.red, fontFamily: "'DM Sans', sans-serif" }}>{soulError}</span>}
        </div>
      </div>
    </div>
    <MemoryPanel />
    <PromotionPanel />
    </div>
  )

  const backBtn = (
    <button onClick={() => setSubTab('Souls')} style={{ marginBottom: '1rem', padding: '8px 14px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: '8px', cursor: 'pointer', fontFamily: "'DM Sans', sans-serif", fontSize: '13px', color: C.muted }}>
      ← Back to Souls
    </button>
  )

  if (subTab === 'External') return <div>{backBtn}<ExternalAgentsPanel /></div>

  // Policy sub-tab
  return <div>{backBtn}<Policy /></div>
}

// ── Policy tab (kept for System tab sub-navigation) ───────────────────────────
function Policy() {
  const [config, setConfig] = useState(null)
  const [raw, setRaw]       = useState('')
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState(null)

  useEffect(() => {
    fetch('/api/config').then(r => r.json()).then(d => {
      setConfig(d); setRaw(JSON.stringify(d, null, 2))
    }).catch(e => setError('Could not load config: ' + e.message))
  }, [])

  const save = async () => {
    setError(null)
    try {
      JSON.parse(raw) // validate
    } catch { setError('Invalid JSON — fix before saving.'); return }
    try {
      await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
      })
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch { setError('Save failed.') }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem', height: '100%' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={sectionLabel}>Master Config — sandy.json</div>
        <textarea
          value={raw} onChange={e => setRaw(e.target.value)}
          style={{
            flex: 1, minHeight: '500px', padding: '1rem',
            fontFamily: "'JetBrains Mono', monospace", fontSize: '14px',
            lineHeight: 1.6, border: `1.5px solid ${C.border}`,
            borderRadius: '10px', background: '#1A1A14', color: '#FAC775',
            outline: 'none', resize: 'vertical', boxSizing: 'border-box', width: '100%',
          }}
        />
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <button onClick={save} style={{
            padding: '12px 24px', background: C.ink, color: C.amber,
            border: 'none', borderRadius: '10px', fontSize: '16px',
            fontFamily: "'DM Sans', sans-serif", fontWeight: 600, cursor: 'pointer',
          }}>Save Policy</button>
          {saved && <span style={{ color: C.green, fontFamily: "'DM Sans', sans-serif", fontSize: '15px' }}>✓ Saved</span>}
          {error && <span style={{ color: C.red, fontFamily: "'DM Sans', sans-serif", fontSize: '15px' }}>{error}</span>}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {config && (
          <>
            <div style={card}>
              <div style={sectionLabel}>Agent Status</div>
              {Object.entries(config.agents || {}).map(([id, cfg]) => (
                <div key={id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: `1px solid ${C.border}` }}>
                  <span style={{ fontSize: '16px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600 }}>{id}</span>
                  <span style={{
                    fontSize: '13px', fontFamily: "'DM Sans', sans-serif",
                    color: cfg.enabled ? C.green : C.muted, fontWeight: 600,
                  }}>{cfg.enabled ? '● enabled' : 'disabled'}</span>
                </div>
              ))}
            </div>

            <div style={card}>
              <div style={sectionLabel}>Tool Policies</div>
              {Object.entries(config.tool_policies || {}).map(([tool, pol]) => (
                <div key={tool} style={{ padding: '8px 0', borderBottom: `1px solid ${C.border}` }}>
                  <div style={{ fontSize: '15px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600, color: C.ink }}>{tool}</div>
                  <div style={{ ...monoSm, fontSize: '12px', marginTop: '2px' }}>
                    {pol.max_tokens_per_call} tokens · {pol.max_calls_per_day}/day · confirm: {pol.confirm ? 'yes' : 'no'}
                  </div>
                </div>
              ))}
            </div>

            <div style={card}>
              <div style={sectionLabel}>Daily Limits</div>
              <div style={{ fontSize: '17px', fontFamily: "'JetBrains Mono', monospace", color: C.ink }}>
                {config.token_budget?.daily_limit?.toLocaleString()} tokens/day
              </div>
              <div style={{ ...monoSm, marginTop: '4px' }}>
                warn at {config.token_budget?.warn_at?.toLocaleString()} · hard stop at {config.token_budget?.hard_stop_at?.toLocaleString()}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Root App ──────────────────────────────────────────────────────────────────
export default function App() {
  const [tab, setTab]         = useState('Dashboard')
  const [budget, setBudget]   = useState(null)
  // Media state lifted here so it survives tab switches — no re-fetch on navigate back
  const [mediaData, setMediaData]       = useState(null)
  const [mediaLoading, setMediaLoading] = useState(false)
  const [mediaError, setMediaError]     = useState(null)

  useEffect(() => {
    const poll = () => fetch('/api/budget').then(r => r.json()).then(setBudget).catch(() => {})
    poll()
    const id = setInterval(poll, 30000)
    return () => clearInterval(id)
  }, [])

  // Pre-load media cache on App mount — Media tab is instant when first clicked
  useEffect(() => {
    fetch('/api/media/digest?stale_ok=1')
      .then(r => r.json())
      .then(d => { if (!d.error) setMediaData(d) })
      .catch(() => {})
  }, [])

  const pct = budget ? Math.min(Math.round(budget.total_used / (budget.effective_limit || budget.daily_limit) * 100), 100) : 0
  const barColor = pct > 90 ? C.red : pct > 75 ? C.amberDeep : C.green

  return (
    <div style={{ minHeight: '100vh', background: C.cream }}>
      {/* Top bar */}
      <div style={{
        background: C.ink, color: C.amber,
        padding: '0 2rem', display: 'flex', alignItems: 'center',
        height: '64px', gap: '1.5rem', position: 'sticky', top: 0, zIndex: 100,
      }}>
        <div style={{
          fontFamily: "'Playfair Display', Georgia, serif",
          fontWeight: 900, fontSize: '22px', letterSpacing: '0.02em',
          color: C.white, whiteSpace: 'nowrap', flexShrink: 0,
        }}>
          Major<span style={{ color: C.amber }}>domo</span>
        </div>

        {/* Nav tabs */}
        <div style={{ display: 'flex', flex: 1, height: '64px', overflowX: 'auto' }}>
          {TABS.map(t => (
            <button key={t} onClick={() => setTab(t)} style={{
              padding: '0 1.25rem', height: '64px', display: 'flex', alignItems: 'center',
              background: 'none', border: 'none',
              borderBottom: tab === t ? `3px solid ${C.amber}` : '3px solid transparent',
              color: tab === t ? C.amber : C.white,
              fontFamily: "'DM Sans', sans-serif", fontWeight: tab === t ? 700 : 500,
              fontSize: '16px', cursor: 'pointer', whiteSpace: 'nowrap',
              transition: 'all 0.15s', letterSpacing: '0.01em',
            }}>{t}</button>
          ))}
        </div>

        {/* Budget pill — compact, full detail on Dashboard */}
        {budget && (
          <div style={{
            fontFamily: "'JetBrains Mono', monospace", fontSize: '13px',
            background: 'rgba(250,199,117,0.1)', color: barColor,
            padding: '4px 10px', borderRadius: '20px',
            border: `1px solid ${barColor}44`, whiteSpace: 'nowrap', flexShrink: 0,
          }}>
            {pct}% {budget.cost_gbp !== undefined ? `· £${budget.cost_gbp.toFixed(2)}` : ''}
          </div>
        )}
      </div>

      {/* Main content */}
      <div style={{ padding: '2.5rem', maxWidth: '1400px', margin: '0 auto' }}>
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          marginBottom: '1.5rem',
        }}>
          <div style={{ fontFamily: "'DM Sans', sans-serif", fontSize: '11px',
            textTransform: 'uppercase', letterSpacing: '0.15em', color: C.muted }}>
            {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            {' · '}{tab}
          </div>
        </div>

        {tab === 'Dashboard' && <Dashboard budget={budget} />}
        {tab === 'Media'     && <MediaTab data={mediaData} setData={setMediaData} loading={mediaLoading} setLoading={setMediaLoading} error={mediaError} setError={setMediaError} />}
        {tab === 'Work'      && <WorkTab />}
        {tab === 'Write'     && <WriteTab />}
        {tab === 'Log'       && <Log />}
        {tab === 'System'    && <SystemTab />}
      </div>
    </div>
  )
}
