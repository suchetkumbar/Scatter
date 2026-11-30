import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase.js'
import { useAuth } from '../auth/AuthProvider.jsx'
import { Logo } from '../components/TopBar.jsx'

/** Landing page for the password-reset email link. */
export default function ResetPassword() {
  const { user, loading } = useAuth()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    const { error } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (error) setError(error.message)
    else navigate('/app', { replace: true })
  }

  return (
    <div className="page-center auth-page">
      <div className="card auth-card">
        <Logo />
        <h1>Choose a new password</h1>
        {loading ? (
          <p className="muted">Checking your reset link…</p>
        ) : !user ? (
          <p className="alert error">This reset link has expired or was already used. Request a new one from the sign-in page.</p>
        ) : (
          <form onSubmit={submit} className="stack">
            <label className="field">
              <span>New password</span>
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {error && <p className="alert error">{error}</p>}
            <button className="btn primary block" disabled={busy}>
              {busy ? 'Saving…' : 'Save password'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
