import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import { isConfigured } from './lib/supabase.js'
import '@fontsource-variable/bricolage-grotesque/wdth.css'
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import './styles.css'

function NotConfigured() {
  return (
    <div className="page-center">
      <div className="card narrow">
        <h1>Scatter is not configured yet</h1>
        <p className="muted">
          Copy <code>.env.example</code> to <code>.env.local</code>, fill in <code>VITE_SUPABASE_URL</code> and{' '}
          <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>, then restart the dev server. On Vercel, add the same two
          variables under Project → Settings → Environment Variables and redeploy.
        </p>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {isConfigured ? (
      <BrowserRouter>
        <App />
      </BrowserRouter>
    ) : (
      <NotConfigured />
    )}
  </StrictMode>,
)
