import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import TopBar from '../components/TopBar.jsx'
import { deleteDataset, listDatasets, renameDataset, setShared, shareUrl } from '../lib/datasets.js'
import { previewColor } from '../lib/preview.js'

const fmtSize = (b) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
const fmtDate = (s) => new Date(s).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

export default function Dashboard() {
  const [items, setItems] = useState(null)
  const [error, setError] = useState('')

  const load = () =>
    listDatasets()
      .then(setItems)
      .catch((e) => setError(e.message))

  useEffect(() => {
    load()
  }, [])

  const replace = (row) => setItems((xs) => xs.map((x) => (x.id === row.id ? row : x)))
  const remove = (id) => setItems((xs) => xs.filter((x) => x.id !== id))

  return (
    <div className="page">
      <TopBar />
      <main className="container">
        <div className="page-head">
          <div>
            <h1>Your datasets</h1>
            <p className="muted">Every dataset is private until you turn on its share link.</p>
          </div>
          <div className="row gap">
            <Link className="btn outline" to="/app/new?sample=1">
              Load sample dataset
            </Link>
            <Link className="btn primary" to="/app/new">
              New dataset
            </Link>
          </div>
        </div>

        {error && (
          <p className="alert error" role="alert">
            {error}{' '}
            <button className="link-btn" onClick={() => (setError(''), load())}>
              Retry
            </button>
          </p>
        )}

        {!items && !error && <div className="muted pad">Loading your datasets…</div>}

        {items && items.length === 0 && (
          <div className="empty card">
            <h2>No datasets yet</h2>
            <p className="muted">Upload a CSV or JSON file, or start with a ready-made sample to see how Scatter works.</p>
            <div className="row gap center">
              <Link className="btn primary" to="/app/new?sample=1">
                Load the sample dataset
              </Link>
              <Link className="btn outline" to="/app/new">
                Upload a file
              </Link>
            </div>
          </div>
        )}

        {items && items.length > 0 && (
          <ul className="dataset-list">
            {items.map((d) => (
              <DatasetRow key={d.id} d={d} onChange={replace} onDelete={remove} onError={setError} />
            ))}
          </ul>
        )}
      </main>
    </div>
  )
}

function DatasetRow({ d, onChange, onDelete, onError }) {
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(d.name)
  const [confirmDel, setConfirmDel] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const input = useRef(null)
  const cancelRename = useRef(false)

  useEffect(() => {
    if (editing) input.current?.select()
  }, [editing])

  useEffect(() => {
    if (!confirmDel) return
    const t = setTimeout(() => setConfirmDel(false), 4000)
    return () => clearTimeout(t)
  }, [confirmDel])

  const run = async (fn) => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      onError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const saveName = () => {
    if (cancelRename.current) {
      cancelRename.current = false
      setName(d.name)
      setEditing(false)
      return
    }
    return run(async () => {
      const next = name.trim()
      setEditing(false)
      if (!next || next === d.name) return setName(d.name)
      onChange(await renameDataset(d.id, next.slice(0, 120)))
    })
  }

  const toggleShare = () => run(async () => onChange(await setShared(d.id, !d.is_shared)))

  const copy = async () => {
    await navigator.clipboard.writeText(shareUrl(d.share_token))
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  const m = d.mapping || {}
  const mappingSummary = [
    m.mode === 'geo' ? `Map of ${m.y}, ${m.x}` : `${m.x} against ${m.y}`,
    m.value && `value ${m.value}`,
    m.category && `grouped by ${m.category}`,
  ].filter(Boolean)

  return (
    <li className={`dataset card ${busy ? 'busy' : ''}`}>
      <Link to={`/app/d/${d.id}`} className="dataset-thumb" aria-label={`Open ${d.name}`} tabIndex={-1}>
        <Thumbnail preview={d.preview} />
      </Link>
      <div className="dataset-main">
        {editing ? (
          <input
            ref={input}
            className="rename-input"
            value={name}
            maxLength={120}
            aria-label="Dataset name"
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                cancelRename.current = true
                e.currentTarget.blur()
              }
            }}
          />
        ) : (
          <Link to={`/app/d/${d.id}`} className="dataset-name">
            {d.name}
          </Link>
        )}
        <div className="dataset-meta muted small">
          <span className="num">{d.row_count.toLocaleString()} rows</span>
          <span>{d.file_type.toUpperCase()}</span>
          <span>{fmtSize(d.size_bytes)}</span>
          <span>{fmtDate(d.created_at)}</span>
        </div>
        <div className="muted small truncate">{mappingSummary.join(', ')}</div>
      </div>

      <div className="dataset-share">
        <label className="switch">
          <input type="checkbox" checked={d.is_shared} onChange={toggleShare} disabled={busy} />
          <span className="switch-track" aria-hidden />
          <span>{d.is_shared ? 'Shared: read-only link' : 'Private'}</span>
        </label>
        {d.is_shared && d.share_token && (
          <div className="share-link">
            <input readOnly value={shareUrl(d.share_token)} onFocus={(e) => e.target.select()} aria-label="Share link" />
            <button className="btn small" onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}
      </div>

      <div className="dataset-actions">
        <button className="btn primary small" onClick={() => navigate(`/app/d/${d.id}`)}>
          Open
        </button>
        <button className="btn ghost small" onClick={() => setEditing(true)} disabled={busy}>
          Rename
        </button>
        <button
          className={`btn small ${confirmDel ? 'danger' : 'ghost'}`}
          disabled={busy}
          onClick={() =>
            confirmDel
              ? run(async () => {
                  await deleteDataset(d)
                  onDelete(d.id)
                })
              : setConfirmDel(true)
          }
        >
          {confirmDel ? 'Confirm delete' : 'Delete'}
        </button>
      </div>
    </li>
  )
}

/** A small SVG sketch of the dataset from its stored preview points. */
function Thumbnail({ preview }) {
  if (!preview?.p?.length) {
    return (
      <svg viewBox="0 0 112 72" aria-hidden>
        <text x="56" y="40" textAnchor="middle" fontSize="10" fill="#5d6579">
          No preview
        </text>
      </svg>
    )
  }
  const dots = []
  const r = preview.p.length / 3 > 250 ? 0.022 : 0.03
  for (let i = 0; i < preview.p.length; i += 3) {
    dots.push(
      <circle key={i} cx={preview.p[i]} cy={-preview.p[i + 1]} r={r} fill={previewColor(preview.mode, preview.p[i + 2])} />,
    )
  }
  return (
    <svg viewBox="-1.12 -1.12 2.24 2.24" preserveAspectRatio="xMidYMid meet" aria-hidden>
      <g opacity="0.9">{dots}</g>
    </svg>
  )
}
