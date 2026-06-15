import { useState, useEffect, useRef } from 'react'

// ── Markdown renderer (handles tables, bold, headers, bullets) ────────────────
function Md({ text }) {
  // Tables: | col | col | → proper table
  const lines = text.split('\n')
  const elements = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    // Table detection: line with | and next line is |---|
    if (line.includes('|') && lines[i+1]?.match(/^\|[-| ]+\|/)) {
      const headers = line.split('|').filter(c => c.trim()).map(c => c.trim())
      i += 2 // skip separator
      const rows = []
      while (i < lines.length && lines[i].includes('|')) {
        rows.push(lines[i].split('|').filter(c => c.trim()).map(c => c.trim()))
        i++
      }
      elements.push(
        <div key={i} style={{ overflowX: 'auto', marginBottom: '1rem' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: '13px', fontFamily: "'JetBrains Mono', monospace", width: '100%' }}>
            <thead>
              <tr>{headers.map((h,j) => <th key={j} style={{ border: '1px solid #E8E6DC', padding: '6px 10px', background: '#F7F5EE', textAlign: 'left', fontWeight: 700 }}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row,j) => <tr key={j}>{row.map((cell,k) => <td key={k} style={{ border: '1px solid #E8E6DC', padding: '6px 10px' }}>{cell}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      )
      continue
    }
    // Headers
    if (line.startsWith('## ')) { elements.push(<h3 key={i} style={{ fontSize: '16px', fontFamily: "'DM Sans', sans-serif", fontWeight: 700, margin: '1.2rem 0 0.4rem', color: '#1A1A14' }}>{line.slice(3)}</h3>); i++; continue }
    if (line.startsWith('# '))  { elements.push(<h2 key={i} style={{ fontSize: '18px', fontFamily: "'DM Sans', sans-serif", fontWeight: 700, margin: '1.5rem 0 0.5rem', color: '#1A1A14' }}>{line.slice(2)}</h2>); i++; continue }
    // Bullets
    if (line.startsWith('- ') || line.startsWith('* ')) {
      elements.push(<div key={i} style={{ paddingLeft: '1rem', marginBottom: '4px', fontSize: '15px', lineHeight: 1.6 }}>· {renderInline(line.slice(2))}</div>)
      i++; continue
    }
    // Blank line
    if (!line.trim()) { elements.push(<div key={i} style={{ height: '0.5rem' }} />); i++; continue }
    // Normal paragraph
    elements.push(<p key={i} style={{ margin: '0 0 0.5rem', fontSize: '15px', lineHeight: 1.7 }}>{renderInline(line)}</p>)
    i++
  }
  return <div>{elements}</div>
}

function renderInline(text) {
  // Bold: **text**
  const parts = text.split(/(\*\*[^*]+\*\*)/)
  return parts.map((p, i) => p.startsWith('**') && p.endsWith('**')
    ? <strong key={i}>{p.slice(2,-2)}</strong>
    : p
  )
}

// ── Palette (mirrors App.jsx) ────────────────────────────────────────────────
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

const card = {
  background: C.white, border: `1px solid ${C.border}`,
  borderRadius: '12px', padding: '1.5rem',
}

const label = {
  fontFamily: "'DM Sans', sans-serif", fontSize: '11px',
  textTransform: 'uppercase', letterSpacing: '0.15em',
  color: C.muted, fontWeight: 600, marginBottom: '0.75rem',
}

const TYPE_COLOR = {
  fund:      { bg: '#EAF3DE', text: '#27500A', border: '#1D9E75' },
  portfolio: { bg: '#E6F1FB', text: '#0C447C', border: '#378ADD' },
  person:    { bg: '#FAEEDA', text: '#633806', border: '#BA7517' },
}

// ── Intent options for document upload ───────────────────────────────────────
const INTENTS = [
  { id: 'partner_note',      label: 'Partner note summary',    prompt: 'Summarise this document as a concise partner note. Facts only, no invented commentary. Bullet format.' },
  { id: 'ceo_questions',     label: 'Top 5 questions for CEO', prompt: 'Based on this document, generate the 5 most important questions to ask the CEO. Be direct, specific, and probe the hard issues.' },
  { id: 'action_items',      label: 'Extract action items',    prompt: 'Extract all action items, commitments, and follow-ups from this document. Format as a clear list with owner if identifiable.' },
  { id: 'board_prep',        label: 'Board prep briefing',     prompt: 'Prepare a board meeting briefing from this document. Cover: key metrics, risks, decisions needed, and talking points.' },
  { id: 'financial',         label: 'Financial triage',        prompt: 'Triage the financial content of this document. Highlight key figures, trends, concerns, and anything requiring immediate attention.' },
  { id: 'calendar_import',   label: '📅 Import to Google Calendar', prompt: '' },
  { id: 'custom',            label: 'Custom instruction…',     prompt: '' },
]

// ── Entity sidebar ────────────────────────────────────────────────────────────
function EntitySidebar({ entities, selected, onSelect }) {
  const orgs    = entities?.orgs    || []
  const people  = entities?.people  || []

  const Item = ({ entity }) => {
    const isSelected = selected?.id === entity.id
    const tc = TYPE_COLOR[entity.type] || TYPE_COLOR.portfolio
    return (
      <div onClick={() => onSelect(entity)} style={{
        padding: '10px 12px', borderRadius: '8px', cursor: 'pointer',
        background: isSelected ? tc.bg : 'transparent',
        border: `1.5px solid ${isSelected ? tc.border : 'transparent'}`,
        marginBottom: '4px', transition: 'all 0.12s',
      }}>
        <div style={{
          fontSize: '14px', fontFamily: "'DM Sans', sans-serif",
          fontWeight: isSelected ? 700 : 500,
          color: isSelected ? C.ink : '#3A3A30',
        }}>{entity.name}</div>
        <div style={{
          fontSize: '12px', fontFamily: "'JetBrains Mono', monospace",
          color: C.muted, marginTop: '2px',
        }}>{entity.role}</div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0', overflowY: 'auto' }}>
      {orgs.length > 0 && <>
        <div style={{ ...label, paddingBottom: '0.5rem' }}>Organisations</div>
        {orgs.map(e => <Item key={e.id} entity={e} />)}
      </>}
      {people.length > 0 && <>
        <div style={{ ...label, paddingTop: '1rem', paddingBottom: '0.5rem' }}>People</div>
        {people.map(e => <Item key={e.id} entity={{ ...e, type: 'person' }} />)}
      </>}
    </div>
  )
}

// ── Person card (lighter) ─────────────────────────────────────────────────────
function PersonCard({ entity, entities }) {
  const org = entities?.orgs?.find(o => o.id === entity.org)
  const [notes, setNotes] = useState('')
  const [vaultNotes, setVaultNotes] = useState([])

  useEffect(() => {
    if (entity.name) {
      fetch(`/api/vault/search?q=${encodeURIComponent(entity.name)}`)
        .then(r => r.json())
        .then(d => setVaultNotes(d.results || []))
        .catch(() => {})
    }
  }, [entity.id])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', overflowY: 'auto' }}>
      {/* Header */}
      <div style={{ ...card }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ fontSize: '22px', fontFamily: "'DM Sans', sans-serif", fontWeight: 700, color: C.ink }}>
              {entity.name}
            </div>
            <div style={{ fontSize: '15px', color: C.muted, fontFamily: "'DM Sans', sans-serif", marginTop: '4px' }}>
              {entity.role}{org ? ` · ${org.name}` : ''}
            </div>
            <div style={{
              display: 'inline-block', marginTop: '8px',
              fontSize: '12px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
              padding: '3px 10px', borderRadius: '12px',
              background: TYPE_COLOR.person.bg, color: TYPE_COLOR.person.text,
            }}>
              {entity.relationship || 'contact'}
            </div>
          </div>
        </div>
      </div>

      {/* Vault notes */}
      {vaultNotes.length > 0 && (
        <div style={{ ...card }}>
          <div style={label}>Vault Notes</div>
          {vaultNotes.map((n, i) => (
            <div key={i} style={{
              padding: '8px 0', borderBottom: `1px solid ${C.border}`,
              fontSize: '14px', fontFamily: "'DM Sans', sans-serif", color: C.ink,
            }}>{n.name}</div>
          ))}
        </div>
      )}

      {/* Notes */}
      <div style={{ ...card }}>
        <div style={label}>Notes</div>
        <textarea
          value={notes} onChange={e => setNotes(e.target.value)}
          placeholder={`Notes on ${entity.name}…`}
          style={{
            width: '100%', minHeight: '120px', padding: '12px',
            fontFamily: 'Georgia, serif', fontSize: '15px', lineHeight: 1.6,
            border: `1.5px solid ${C.border}`, borderRadius: '8px',
            background: C.white, color: C.ink, outline: 'none', resize: 'vertical',
            boxSizing: 'border-box',
          }}
        />
      </div>
    </div>
  )
}

// ── Upload intent dialog ──────────────────────────────────────────────────────
function IntentDialog({ file, entity, onSubmit, onCancel }) {
  const [selected, setSelected] = useState(null)
  const [custom, setCustom]     = useState('')
  const [estimate, setEstimate] = useState(null)
  const [estimating, setEstimating] = useState(false)

  const fetchEstimate = async (intentId) => {
    setEstimating(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('taskType', intentId)
      fd.append('agentModel', 'claude-sonnet-4-6')
      fd.append('instruction', intentId === 'custom' ? custom : INTENTS.find(i => i.id === intentId)?.prompt || '')
      const r = await fetch('/api/work/estimate', { method: 'POST', body: fd })
      const d = await r.json()
      setEstimate(d.formatted)
    } catch { setEstimate(null) }
    setEstimating(false)
  }

  const selectIntent = (id) => {
    setSelected(id)
    if (id !== 'custom') fetchEstimate(id)
    else setEstimate(null)
  }

  const submit = () => {
    const intent = selected === 'custom'
      ? custom
      : INTENTS.find(i => i.id === selected)?.prompt || ''
    // calendar_import has no prompt text — that's fine, route by taskType
    if (intent || selected === 'calendar_import') onSubmit(file, intent, selected, estimate?.tokens)
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(26,26,20,0.6)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200,
    }}>
      <div style={{
        background: C.white, borderRadius: '16px', padding: '2rem',
        width: '480px', maxWidth: '90vw', boxShadow: '0 20px 60px rgba(0,0,0,0.2)',
      }}>
        <div style={{ fontSize: '18px', fontFamily: "'DM Sans', sans-serif", fontWeight: 700, color: C.ink, marginBottom: '4px' }}>
          {file.name}
        </div>
        <div style={{ ...label, marginBottom: '1rem' }}>
          For {entity.name} — what do you want?
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '1.25rem' }}>
          {INTENTS.map(intent => (
            <button key={intent.id} onClick={() => selectIntent(intent.id)} style={{
              padding: '10px 14px', borderRadius: '8px', textAlign: 'left', cursor: 'pointer',
              fontFamily: "'DM Sans', sans-serif", fontSize: '14px', fontWeight: 500,
              border: `1.5px solid ${selected === intent.id ? C.amberDeep : C.border}`,
              background: selected === intent.id ? '#FAEEDA' : C.surface,
              color: selected === intent.id ? C.amberDeep : C.ink,
              transition: 'all 0.1s',
            }}>{intent.label}</button>
          ))}
        </div>

        {selected === 'custom' && (
          <textarea
            value={custom} onChange={e => setCustom(e.target.value)}
            placeholder="Describe what you want from this document…"
            autoFocus
            style={{
              width: '100%', minHeight: '80px', padding: '10px 12px',
              fontFamily: 'Georgia, serif', fontSize: '15px', lineHeight: 1.5,
              border: `1.5px solid ${C.border}`, borderRadius: '8px',
              background: C.white, color: C.ink, outline: 'none', resize: 'vertical',
              boxSizing: 'border-box', marginBottom: '1rem',
            }}
          />
        )}

        {/* Cost estimate */}
        {(estimate || estimating) && (
          <div style={{
            background: C.surface, border: `1px solid ${C.border}`,
            borderRadius: '8px', padding: '10px 14px', marginBottom: '1rem',
            display: 'flex', alignItems: 'center', gap: '10px',
          }}>
            {estimating
              ? <span style={{ fontSize: '13px', color: C.muted, fontFamily: "'JetBrains Mono', monospace" }}>Estimating…</span>
              : <>
                  <span style={{ fontSize: '20px' }}>{estimate.confIcon}</span>
                  <div>
                    <div style={{ fontSize: '15px', fontFamily: "'JetBrains Mono', monospace", fontWeight: 700, color: C.ink }}>
                      {estimate.label}
                    </div>
                    <div style={{ fontSize: '11px', color: C.muted, fontFamily: "'DM Sans', sans-serif", marginTop: '2px' }}>
                      {estimate.tokens} · {estimate.tooltip}
                    </div>
                  </div>
                </>
            }
          </div>
        )}

        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
          <button onClick={onCancel} style={{
            padding: '10px 20px', background: C.surface, color: C.muted,
            border: `1px solid ${C.border}`, borderRadius: '8px', cursor: 'pointer',
            fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: '14px',
          }}>Cancel</button>
          <button onClick={submit} disabled={!selected || (selected === 'custom' && !custom.trim()) || estimating} style={{
            padding: '10px 24px', background: selected && !estimating ? C.ink : C.border,
            color: selected && !estimating ? C.amber : C.muted,
            border: 'none', borderRadius: '8px', cursor: selected && !estimating ? 'pointer' : 'default',
            fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: '14px',
          }}>
            {estimate ? `Process · ${estimate.cost} →` : 'Process →'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Calendar preview — editable list with checkboxes ─────────────────────────
function CalendarPreview({ preview, confirming, onCancel, onConfirm }) {
  const [items, setItems] = useState(() =>
    preview.entries.map(e => ({ ...e, selected: true, editing: false }))
  )

  const toggle = i => setItems(its => its.map((it, j) => j === i ? { ...it, selected: !it.selected } : it))
  const update = (i, field, val) => setItems(its => its.map((it, j) => j === i ? { ...it, [field]: val } : it))
  const toggleEdit = i => setItems(its => its.map((it, j) => j === i ? { ...it, editing: !it.editing } : { ...it, editing: false }))

  const selectedCount = items.filter(it => it.selected).length

  const inp = (val, onChange) => (
    <input value={val || ''} onChange={e => onChange(e.target.value)} style={{
      padding:'3px 6px', fontFamily:"'JetBrains Mono', monospace", fontSize:'12px',
      border:`1px solid ${C.amberDeep}`, borderRadius:'4px', outline:'none',
      background:'#FFFEF7', color:C.ink, width:'100%', boxSizing:'border-box',
    }} />
  )

  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(26,26,20,0.6)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:200 }}>
      <div style={{ background:C.white, borderRadius:'16px', padding:'2rem', width:'620px', maxWidth:'95vw', maxHeight:'85vh', display:'flex', flexDirection:'column', gap:'1rem', boxShadow:'0 20px 60px rgba(0,0,0,0.2)' }}>

        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start' }}>
          <div>
            <div style={{ fontSize:'17px', fontFamily:"'DM Sans', sans-serif", fontWeight:700, color:C.ink }}>
              Review calendar import
            </div>
            <div style={{ fontSize:'12px', color:C.muted, fontFamily:"'DM Sans', sans-serif", marginTop:'3px' }}>
              {preview.filename} · Tick to include · Click ✎ to edit
            </div>
          </div>
          <button onClick={() => setItems(its => its.map(it => ({ ...it, selected: true })))} style={{
            fontSize:'12px', padding:'4px 10px', background:C.surface, border:`1px solid ${C.border}`,
            borderRadius:'6px', cursor:'pointer', fontFamily:"'DM Sans', sans-serif", color:C.muted,
          }}>Select all</button>
        </div>

        <div style={{ overflowY:'auto', flex:1, display:'flex', flexDirection:'column', gap:'4px' }}>
          {items.map((e, i) => (
            <div key={i} style={{
              borderRadius:'8px', border:`1.5px solid ${e.selected ? C.border : '#E8E6DC44'}`,
              background: e.selected ? C.surface : '#F7F5EE66',
              opacity: e.selected ? 1 : 0.5, transition:'all 0.1s',
            }}>
              {/* Main row */}
              <div style={{ display:'grid', gridTemplateColumns:'28px 100px 1fr 28px', gap:'6px', padding:'8px 10px', alignItems:'center' }}>
                <input type="checkbox" checked={e.selected} onChange={() => toggle(i)}
                  style={{ width:'16px', height:'16px', cursor:'pointer', accentColor:C.amberDeep }} />
                <div style={{ fontFamily:"'JetBrains Mono', monospace", fontSize:'11px', color:C.amberDeep, fontWeight:700, lineHeight:1.4 }}>
                  {e.date}<br/>
                  <span style={{ color:C.muted, fontWeight:400 }}>{e.startTime || 'all day'}{e.endTime ? '–'+e.endTime : ''}</span>
                </div>
                <div style={{ fontSize:'14px', fontFamily:"'DM Sans', sans-serif", fontWeight:600, color:C.ink }}>{e.title}</div>
                <button onClick={() => toggleEdit(i)} title="Edit" style={{
                  background:'none', border:'none', cursor:'pointer', fontSize:'14px',
                  color: e.editing ? C.amberDeep : C.muted, padding:'2px',
                }}>✎</button>
              </div>
              {/* Edit row */}
              {e.editing && (
                <div style={{ padding:'0 10px 10px', display:'grid', gridTemplateColumns:'1fr 1fr 1fr 1fr', gap:'6px' }}>
                  <div><div style={{ fontSize:'10px', color:C.muted, marginBottom:'2px' }}>Title</div>
                    {inp(e.title, v => update(i,'title',v))}</div>
                  <div><div style={{ fontSize:'10px', color:C.muted, marginBottom:'2px' }}>Date (YYYY-MM-DD)</div>
                    {inp(e.date, v => update(i,'date',v))}</div>
                  <div><div style={{ fontSize:'10px', color:C.muted, marginBottom:'2px' }}>Start (HH:MM)</div>
                    {inp(e.startTime, v => update(i,'startTime',v))}</div>
                  <div><div style={{ fontSize:'10px', color:C.muted, marginBottom:'2px' }}>End (HH:MM)</div>
                    {inp(e.endTime, v => update(i,'endTime',v))}</div>
                </div>
              )}
            </div>
          ))}
        </div>

        {preview.rejected?.length > 0 && (
          <div style={{ fontSize:'11px', color:C.muted, fontFamily:"'DM Sans', sans-serif" }}>
            {preview.rejected.length} skipped (bad dates/titles): {preview.rejected.map(r => r.title || r.reason).slice(0,5).join(', ')}
          </div>
        )}

        <div style={{ display:'flex', gap:'10px', justifyContent:'space-between', alignItems:'center' }}>
          <div style={{ fontSize:'13px', color:C.muted, fontFamily:"'DM Sans', sans-serif" }}>
            {selectedCount} of {items.length} selected
          </div>
          <div style={{ display:'flex', gap:'10px' }}>
            <button onClick={onCancel} style={{ padding:'10px 20px', background:C.surface, color:C.muted, border:`1px solid ${C.border}`, borderRadius:'8px', cursor:'pointer', fontFamily:"'DM Sans', sans-serif", fontWeight:600, fontSize:'14px' }}>Cancel</button>
            <button disabled={confirming || selectedCount === 0} onClick={() => onConfirm(items.filter(it => it.selected))} style={{
              padding:'10px 24px', background: confirming || !selectedCount ? C.border : C.ink,
              color: confirming || !selectedCount ? C.muted : C.amber,
              border:'none', borderRadius:'8px', cursor: confirming || !selectedCount ? 'default' : 'pointer',
              fontFamily:"'DM Sans', sans-serif", fontWeight:600, fontSize:'14px',
            }}>
              {confirming ? 'Creating…' : `Add ${selectedCount} to Google Calendar →`}
            </button>
          </div>
        </div>

      </div>
    </div>
  )
}

// ── Entity workspace (org) ────────────────────────────────────────────────────
function EntityWorkspace({ entity }) {
  const [vaultNotes, setVaultNotes]   = useState([])
  const [vaultNote, setVaultNote]     = useState(null)
  const [calendar, setCalendar]       = useState([])
  const [messages, setMessages]       = useState([])
  const [input, setInput]             = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [dragging, setDragging]           = useState(false)
  const [pendingFile, setPendingFile]     = useState(null)
  const [processing, setProcessing]       = useState(false)
  const [calPreview, setCalPreview]       = useState(null)
  const [calConfirming, setCalConfirming] = useState(false)
  const [processResult, setProcessResult] = useState(null)
  const [activeDoc, setActiveDoc]         = useState(null)   // { filename, analysis }
  const endRef  = useRef(null)
  const tc      = TYPE_COLOR[entity.type] || TYPE_COLOR.portfolio

  useEffect(() => {
    setVaultNotes([]); setVaultNote(null); setCalendar([])
    setMessages([{ role: 'agent', text: `${entity.name} context loaded. What do you need?` }])
    setProcessResult(null)
    setActiveDoc(null)

    // Load vault notes
    fetch(`/api/vault/search?q=${encodeURIComponent(entity.name)}`)
      .then(r => r.json())
      .then(d => setVaultNotes(d.results || []))
      .catch(() => {})
  }, [entity.id])

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  const openNote = async (path) => {
    try {
      const r = await fetch(`/api/vault/note?path=${encodeURIComponent(path)}`)
      const d = await r.json()
      setVaultNote({ path, content: d.content })
    } catch {}
  }

  const send = async () => {
    if (!input.trim() || chatLoading) return
    const msg = input.trim()
    setInput('')
    setMessages(m => [...m, { role: 'user', text: msg }])
    setChatLoading(true)
    try {
      let contextual = `[Context: Working on ${entity.name} — ${entity.role}]\n\n`
      if (activeDoc) contextual += `[Active document: ${activeDoc.filename}]\n${activeDoc.analysis}\n\n`
      contextual += msg
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: contextual }),
      })
      const d = await r.json()
      setMessages(m => [...m, { role: 'agent', text: d.response }])
    } catch {
      setMessages(m => [...m, { role: 'agent', text: 'Connection error.' }])
    }
    setChatLoading(false)
  }

  const onDrop = e => {
    e.preventDefault(); setDragging(false)
    const file = e.dataTransfer?.files?.[0] || e.target.files?.[0]
    if (file) setPendingFile(file)
  }

  const processFile = async (file, intent, taskType = 'custom', estimatedTokens = 0) => {
    setPendingFile(null)
    setProcessing(true)
    setProcessResult(null)
    try {
      const fd = new FormData()
      fd.append('file', file)

      if (taskType === 'calendar_import') {
        // Phase 1: extract only — show preview before touching Google Calendar
        const r = await fetch('/api/work/calendar-extract', { method: 'POST', body: fd })
        const d = await r.json()
        setProcessing(false)
        if (d.error) {
          setProcessResult(`Error: ${d.error}`)
          setMessages(m => [...m, { role: 'user', text: `[Calendar: ${file.name}]` }, { role: 'agent', text: `⚠️ ${d.error}` }])
        } else {
          setCalPreview({ entries: d.entries, rejected: d.rejected, filename: file.name })
          setMessages(m => [...m,
            { role: 'user', text: `[Calendar: ${file.name}]` },
            { role: 'agent', text: `Linda extracted ${d.entries.length} events${d.rejected?.length ? ` (${d.rejected.length} skipped — bad dates/titles)` : ''}. Review below before importing to Google Calendar.` },
          ])
        }
        return
      }

      // Non-calendar: normal ingest flow
      fd.append('intent', intent)
      fd.append('taskType', taskType)
      fd.append('entity', entity.name)
      fd.append('entityId', entity.id)
      fd.append('estimatedTokens', String(estimatedTokens))
      const r = await fetch('/api/work/ingest', { method: 'POST', body: fd })
      const d = await r.json()
      if (d.error) {
        setProcessResult(`Error: ${d.error}`)
        setMessages(m => [...m, { role: 'user', text: `[Uploaded: ${file.name}]` }, { role: 'agent', text: `⚠️ ${d.error}` }])
      } else {
        const agentLabel = d.agent ? `${d.agent} —\n\n` : ''
        const resultText = d.result || d.message || 'No analysis returned.'
        setProcessResult(`✓ ${d.agent || 'Agent'} · ${d.tokens?.toLocaleString() || '?'} tokens${d.vaultPath ? ` · saved to ${d.vaultPath}` : ''}`)
        setActiveDoc({ filename: file.name, analysis: resultText })
        setMessages(m => [...m,
          { role: 'user',  text: `[Uploaded: ${file.name}]` },
          { role: 'agent', text: `${agentLabel}${resultText}` },
        ])
      }
    } catch (e) {
      setProcessResult('Error: ' + e.message)
    }
    setProcessing(false)
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: '1.25rem', height: '100%', minHeight: 0 }}>

      {/* Left: vault + upload */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', overflowY: 'auto' }}>

        {/* Entity header */}
        <div style={{ ...card, padding: '1rem 1.25rem' }}>
          <div style={{ fontSize: '18px', fontFamily: "'DM Sans', sans-serif", fontWeight: 700, color: C.ink }}>
            {entity.name}
          </div>
          <div style={{ fontSize: '13px', color: C.muted, fontFamily: "'DM Sans', sans-serif", marginTop: '3px' }}>
            {entity.role}
          </div>
          <div style={{
            display: 'inline-block', marginTop: '8px',
            fontSize: '11px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
            padding: '2px 10px', borderRadius: '12px',
            background: tc.bg, color: tc.text,
          }}>{entity.type}</div>
        </div>

        {/* Vault notes */}
        <div style={{ ...card, padding: '1rem 1.25rem', flex: vaultNotes.length ? '0 0 auto' : undefined }}>
          <div style={label}>Vault Notes {vaultNotes.length ? `(${vaultNotes.length})` : ''}</div>
          {vaultNotes.length === 0
            ? <div style={{ fontSize: '13px', color: C.muted, fontFamily: 'Georgia, serif', fontStyle: 'italic' }}>
                No notes yet.
              </div>
            : vaultNotes.map((n, i) => (
                <div key={i} onClick={() => openNote(n.path)} style={{
                  padding: '7px 0', borderBottom: `1px solid ${C.border}`,
                  cursor: 'pointer', fontSize: '13px',
                  fontFamily: "'DM Sans', sans-serif",
                  color: vaultNote?.path === n.path ? C.amberDeep : C.ink,
                  fontWeight: vaultNote?.path === n.path ? 600 : 400,
                  transition: 'color 0.1s',
                }}
                  onMouseEnter={e => e.currentTarget.style.color = C.amberDeep}
                  onMouseLeave={e => e.currentTarget.style.color = vaultNote?.path === n.path ? C.amberDeep : C.ink}
                >{n.name}</div>
              ))
          }
        </div>

        {/* Note reader */}
        {vaultNote && (
          <div style={{ ...card, padding: '1rem 1.25rem', maxHeight: '300px', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
              <div style={{ ...label, marginBottom: 0 }}>{vaultNote.path.split('/').pop().replace('.md','')}</div>
              <button onClick={() => setVaultNote(null)} style={{
                background: 'none', border: 'none', cursor: 'pointer',
                color: C.muted, fontSize: '16px', padding: 0,
              }}>×</button>
            </div>
            <pre style={{
              fontFamily: 'Georgia, serif', fontSize: '13px', lineHeight: 1.6,
              whiteSpace: 'pre-wrap', color: C.ink, margin: 0,
            }}>{vaultNote.content}</pre>
          </div>
        )}

        {/* Upload drop zone */}
        <div
          onDragOver={e => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => document.getElementById(`file-${entity.id}`).click()}
          style={{
            border: `2px dashed ${dragging ? C.amberDeep : C.border}`,
            borderRadius: '10px', padding: '1.25rem',
            textAlign: 'center', cursor: 'pointer',
            background: dragging ? '#FAEEDA' : C.surface,
            transition: 'all 0.15s',
          }}
        >
          <div style={{ fontSize: '24px', marginBottom: '6px' }}>📄</div>
          <div style={{ fontSize: '13px', fontFamily: "'DM Sans', sans-serif", color: C.muted }}>
            {processing ? 'Processing…' : 'Drop board pack, report, or doc'}
          </div>
          <input
            id={`file-${entity.id}`} type="file"
            accept=".pdf,.docx,.xlsx,.xls,.pptx,.md,.txt"
            style={{ display: 'none' }} onChange={onDrop}
          />
        </div>
      </div>

      {/* Right: chat */}
      <div style={{ ...card, display: 'flex', flexDirection: 'column', minHeight: 0, padding: '1.25rem' }}>
        <div style={{ ...label }}>
          {entity.name} — {entity.type === 'fund' ? 'Work Secretary + VC Associate' : 'VC Associate + Work Secretary'}
        </div>

        {/* Process result */}
        {processResult && (
          <div style={{
            background: '#EAF3DE', border: `1px solid #1D9E75`,
            borderRadius: '8px', padding: '0.75rem 1rem', marginBottom: '0.75rem',
            fontSize: '14px', fontFamily: 'Georgia, serif', color: C.ink, lineHeight: 1.6,
          }}>
            {processResult}
            <button onClick={() => setProcessResult(null)} style={{
              float: 'right', background: 'none', border: 'none',
              cursor: 'pointer', color: C.muted, fontSize: '16px',
            }}>×</button>
          </div>
        )}

        {/* Messages */}
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.75rem', paddingRight: '4px', marginBottom: '0.75rem' }}>
          {messages.map((m, i) => (
            <div key={i} style={m.role === 'user' ? {
              alignSelf: 'flex-end', background: C.ink, color: C.cream,
              padding: '10px 16px', borderRadius: '12px 12px 2px 12px',
              fontFamily: "'DM Sans', sans-serif", fontSize: '15px', lineHeight: 1.5, maxWidth: '75%',
            } : {
              alignSelf: 'flex-start', background: C.surface, border: `1px solid ${C.border}`,
              padding: '12px 16px', borderRadius: '2px 12px 12px 12px',
              fontFamily: 'Georgia, serif', fontSize: '16px', lineHeight: 1.7, maxWidth: '85%', color: '#2A2A20',
            }}>
              {m.role === 'agent' ? <Md text={m.text} /> : m.text}
              {m.role === 'agent' && m.text.length > 200 && (
                <button onClick={() => {
                  const blob = new Blob([m.text], { type: 'text/markdown' })
                  const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
                  a.download = `analysis-${new Date().toISOString().slice(0,10)}.md`; a.click()
                }} style={{
                  display: 'block', marginTop: '0.75rem', padding: '6px 14px',
                  background: C.ink, color: C.amber, border: 'none', borderRadius: '6px',
                  fontSize: '12px', fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
                  cursor: 'pointer', width: 'fit-content',
                }}>↓ Download .md</button>
              )}
            </div>
          ))}
          {chatLoading && (
            <div style={{ color: C.muted, fontStyle: 'italic', fontFamily: 'Georgia, serif', fontSize: '15px' }}>
              Thinking…
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Pinned doc indicator */}
        {activeDoc && (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            background: '#FAEEDA', border: `1px solid ${C.amberDeep}`,
            borderRadius: '8px', padding: '6px 12px', marginBottom: '6px',
            fontSize: '12px', fontFamily: "'DM Sans', sans-serif", color: C.amberDeep,
          }}>
            <span>📄 {activeDoc.filename} — in context</span>
            <button onClick={() => setActiveDoc(null)} style={{
              background: 'none', border: 'none', cursor: 'pointer',
              color: C.amberDeep, fontSize: '16px', padding: '0 0 0 8px', lineHeight: 1,
            }}>×</button>
          </div>
        )}

        {/* Input */}
        <div style={{ display: 'flex', gap: '8px' }}>
          <input
            value={input} onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && send()}
            placeholder={`Ask about ${entity.name}…`}
            style={{
              flex: 1, padding: '11px 14px', fontSize: '15px',
              fontFamily: 'Georgia, serif', border: `1.5px solid ${C.border}`,
              borderRadius: '8px', background: C.white, color: C.ink, outline: 'none',
            }}
          />
          <button onClick={send} disabled={chatLoading} style={{
            padding: '11px 20px', background: C.ink, color: C.amber,
            border: 'none', borderRadius: '8px', cursor: 'pointer',
            fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: '14px',
          }}>{chatLoading ? '…' : '→'}</button>
        </div>
      </div>

      {/* Calendar preview overlay — editable, with checkboxes */}
      {calPreview && (
        <CalendarPreview
          preview={calPreview}
          confirming={calConfirming}
          onCancel={() => setCalPreview(null)}
          onConfirm={async (entries) => {
            setCalConfirming(true)
            try {
              const r = await fetch('/api/work/calendar-confirm', {
                method:'POST', headers:{'Content-Type':'application/json'},
                body: JSON.stringify({ entries })
              })
              const d = await r.json()
              setCalPreview(null)
              setProcessResult(`✓ Linda · ${d.created} events added to Google Calendar`)
              setMessages(m => [...m, { role:'agent', text: d.summary || `${d.created} events created.` }])
            } catch (e) { setProcessResult('Error: ' + e.message) }
            setCalConfirming(false)
          }}
        />
      )}

      {/* Intent dialog overlay */}
      {pendingFile && (
        <IntentDialog
          file={pendingFile}
          entity={entity}
          onSubmit={processFile}
          onCancel={() => setPendingFile(null)}
        />
      )}
    </div>
  )
}

// ── Root Work tab ─────────────────────────────────────────────────────────────
export default function WorkTab() {
  const [entities, setEntities]       = useState({ orgs: [], people: [] })
  const [selected, setSelected]       = useState(null)

  useEffect(() => {
    fetch('/api/config').then(r => r.json()).then(cfg => {
      const ents = cfg.entities || { orgs: [], people: [] }
      setEntities(ents)

      // Auto-select: last visited (localStorage) or first org
      const lastId = localStorage.getItem('majordomo_work_entity')
      const all    = [...(ents.orgs || []), ...(ents.people || [])]
      const found  = lastId ? all.find(e => e.id === lastId) : null
      setSelected(found || ents.orgs?.[0] || null)
    }).catch(() => {})
  }, [])

  const selectEntity = (entity) => {
    setSelected(entity)
    localStorage.setItem('majordomo_work_entity', entity.id)
  }

  const isPerson = (e) => e && (e.org !== undefined || entities.people?.some(p => p.id === e.id))

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: '1.5rem', height: 'calc(100vh - 180px)' }}>
      <EntitySidebar entities={entities} selected={selected} onSelect={selectEntity} />
      <div style={{ minHeight: 0, overflowY: 'auto' }}>
        {!selected && (
          <div style={{ color: C.muted, fontFamily: 'Georgia, serif', fontSize: '18px', padding: '3rem' }}>
            Select an entity to begin.
          </div>
        )}
        {selected && isPerson(selected) && (
          <PersonCard entity={selected} entities={entities} />
        )}
        {selected && !isPerson(selected) && (
          <EntityWorkspace entity={selected} />
        )}
      </div>
    </div>
  )
}
