import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import Explorer from '../viz/Explorer.jsx'
import { loadOwnDataset, setShared, shareUrl } from '../lib/datasets.js'

export default function Viewer() {
  const { id } = useParams()
  const [state, setState] = useState({ status: 'loading' })
  const [copied, setCopied] = useState(false)
  const [shareError, setShareError] = useState('')

  useEffect(() => {
    let alive = true
    setState({ status: 'loading' })
    loadOwnDataset(id)
      .then(({ ds, rows }) => alive && setState({ status: 'ready', ds, rows }))
      .catch((e) => alive && setState({ status: 'error', message: e.message }))
    return () => {
      alive = false
    }
  }, [id])

  if (state.status === 'loading') return <div className="page-center muted">Loading dataset…</div>
  if (state.status === 'error')
    return (
      <div className="page-center">
        <div className="card narrow">
          <h1>Could not open this dataset</h1>
          <p className="muted">{state.message}</p>
          <Link className="btn primary" to="/app">
            Back to your datasets
          </Link>
        </div>
      </div>
    )

  const { ds, rows } = state
  const toggleShare = async () => {
    setShareError('')
    try {
      const next = await setShared(ds.id, !ds.is_shared)
      setState((s) => ({ ...s, ds: { ...s.ds, ...next } }))
    } catch (e) {
      setShareError(e.message)
    }
  }
  const copy = async () => {
    await navigator.clipboard.writeText(shareUrl(ds.share_token))
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <Explorer
      rows={rows}
      mapping={ds.mapping}
      title={ds.name}
      meta={ds.is_shared ? 'Anyone with the link can view it' : 'Only you can see it'}
      actions={
        <>
          {shareError && <span className="alert error small">{shareError}</span>}
          <Link className="btn ghost" to="/app">
            Your datasets
          </Link>
          <button className="btn ghost" onClick={toggleShare}>
            {ds.is_shared ? 'Stop sharing' : 'Create share link'}
          </button>
          {ds.is_shared && ds.share_token && (
            <button className="btn primary" onClick={copy}>
              {copied ? 'Link copied' : 'Copy share link'}
            </button>
          )}
        </>
      }
    />
  )
}
