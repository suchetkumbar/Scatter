import { Link, useNavigate } from 'react-router-dom'
import { signOut, useAuth } from '../auth/AuthProvider.jsx'

export function Logo() {
  return (
    <Link to="/" className="logo" aria-label="Scatter home">
      <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden>
        <g fill="#338ced">
          <circle cx="9" cy="21" r="2.6" />
          <circle cx="15" cy="12" r="2.6" />
          <circle cx="22" cy="17" r="2.6" />
        </g>
        <g fill="#e76624">
          <circle cx="24" cy="8" r="1.9" />
          <circle cx="11" cy="9" r="1.5" />
        </g>
        <circle cx="19" cy="25" r="1.7" fill="#00a888" />
      </svg>
      <span>Scatter</span>
    </Link>
  )
}

export default function TopBar({ children }) {
  const { user } = useAuth()
  const navigate = useNavigate()
  return (
    <header className="topbar">
      <Logo />
      <div className="topbar-right">
        {children}
        {user ? (
          <>
            <span className="muted small hide-sm">{user.email}</span>
            <button
              className="btn ghost"
              onClick={async () => {
                await signOut()
                navigate('/')
              }}
            >
              Sign out
            </button>
          </>
        ) : (
          <Link className="btn ghost" to="/login">
            Sign in
          </Link>
        )}
      </div>
    </header>
  )
}
