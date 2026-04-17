import { useState, useEffect } from 'react'

const MODES = [
  { key: 'journal', label: 'Journal', placeholder: 'What happened today? How do you feel? What are you thinking?', icon: '📓' },
  { key: 'essay',   label: 'Essay',   placeholder: 'Start writing...', icon: '✍️' },
  { key: 'aphorism',label: 'Aphorism',placeholder: 'A thought worth keeping...', icon: '💡' },
]

export default function WriteTab() {
  const [mode, setMode]       = useState('journal')
  const [title, setTitle]     = useState('')
  const [text, setText]       = useState('')
  const [status, setStatus]   = useState(null)  // null | 'saving' | 'saved' | 'error'
  const [todayLog, setTodayLog] = useState(null)

  const currentMode = MODES.find(m => m.key === mode)

  useEffect(() => {
    if (mode === 'journal') fetchTodayJournal()
  }, [mode])

  async function fetchTodayJournal() {
    try {
      const res = await fetch('/api/journal/today')
      const data = await res.json()
      setTodayLog(data.content)
    } catch {
      setTodayLog(null)
    }
  }

  async function handleSave() {
    if (!text.trim()) return
    setStatus('saving')
    try {
      const body = { mode, text: text.trim() }
      if (mode === 'essay') body.title = title.trim() || 'Untitled Essay'

      const res = await fetch('/api/journal/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (!res.ok) throw new Error('Save failed')
      setStatus('saved')
      if (mode === 'journal') fetchTodayJournal()
      setTimeout(() => {
        setText('')
        if (title) setTitle('')
      }, 1500)
      setTimeout(() => setStatus(null), 3000)
    } catch {
      setStatus('error')
      setTimeout(() => setStatus(null), 3000)
    }
  }

  function handleKeyDown(e) {
    // Cmd+Enter to save
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') handleSave()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 24 }}>

      {/* Mode selector */}
      <div style={{ display: 'flex', gap: 8 }}>
        {MODES.map(m => (
          <button
            key={m.key}
            onClick={() => { setMode(m.key); setText(''); setTitle('') }}
            style={{
              padding: '6px 16px',
              borderRadius: 20,
              border: mode === m.key ? '2px solid #c9a84c' : '1px solid #ccc',
              background: mode === m.key ? '#fffbf0' : 'white',
              color: mode === m.key ? '#c9a84c' : '#666',
              fontWeight: mode === m.key ? 600 : 400,
              cursor: 'pointer',
              fontSize: 14,
            }}
          >
            {m.icon} {m.label}
          </button>
        ))}
      </div>

      {/* Title field (essay only) */}
      {mode === 'essay' && (
        <input
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="Essay title..."
          style={{
            fontSize: 22,
            fontWeight: 600,
            border: 'none',
            borderBottom: '2px solid #e8e4dc',
            outline: 'none',
            padding: '8px 0',
            background: 'transparent',
            fontFamily: 'Georgia, serif',
          }}
        />
      )}

      {/* Main textarea */}
      <textarea
        value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={currentMode.placeholder}
        style={{
          flex: 1,
          minHeight: mode === 'aphorism' ? 80 : 300,
          maxHeight: mode === 'aphorism' ? 120 : 500,
          fontSize: mode === 'essay' ? 17 : 15,
          lineHeight: 1.7,
          fontFamily: mode === 'essay' ? 'Georgia, serif' : 'inherit',
          border: '1px solid #e8e4dc',
          borderRadius: 8,
          padding: 16,
          outline: 'none',
          resize: 'vertical',
          background: '#fafaf8',
        }}
      />

      {/* Save button + status */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button
          onClick={handleSave}
          disabled={!text.trim() || status === 'saving'}
          style={{
            padding: '10px 28px',
            background: text.trim() ? '#1a1a1a' : '#ccc',
            color: 'white',
            border: 'none',
            borderRadius: 6,
            fontSize: 14,
            fontWeight: 600,
            cursor: text.trim() ? 'pointer' : 'default',
          }}
        >
          {status === 'saving' ? 'Saving...' : `Save ${currentMode.icon}`}
        </button>
        <span style={{ fontSize: 12, color: '#999' }}>⌘↵ to save</span>
        {status === 'saved' && <span style={{ color: '#4a7c59', fontSize: 13 }}>✓ Saved to vault</span>}
        {status === 'error' && <span style={{ color: '#c0392b', fontSize: 13 }}>✗ Save failed — is Obsidian running?</span>}
      </div>

      {/* Today's journal log (journal mode only) */}
      {mode === 'journal' && todayLog && todayLog !== 'No journal entries yet today.' && (
        <div style={{ borderTop: '1px solid #e8e4dc', paddingTop: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: '#999', letterSpacing: 1, marginBottom: 8 }}>
            TODAY'S JOURNAL
          </div>
          <pre style={{
            fontFamily: 'inherit',
            fontSize: 13,
            color: '#555',
            lineHeight: 1.7,
            whiteSpace: 'pre-wrap',
            margin: 0,
            maxHeight: 200,
            overflowY: 'auto',
          }}>
            {todayLog}
          </pre>
        </div>
      )}
    </div>
  )
}
