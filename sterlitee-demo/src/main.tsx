import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ChangePassword, Login } from './auth/Login'
import { useGoogleAuth } from './auth/googleAuth'
import './styles.css'
import './styles/mobile-shell.css'
import './styles/mobile-record.css'
import './styles/mobile-admin.css'
import { applyStoredTheme } from './theme'
import { ErrorBoundary, startMonitoring } from './monitoring'
applyStoredTheme()
startMonitoring()

function Root() {
  const auth = useGoogleAuth()
  if (auth.status === 'loading') return null
  if (auth.status === 'signedOut') return <Login error={auth.error} onSignIn={() => void auth.signIn()} onSignInWithLogin={auth.signInWithLogin} />
  if (auth.mustChangePassword) return <ChangePassword error={auth.error} onChange={auth.changePassword} onSignOut={() => void auth.signOut()} />
  return <App email={auth.email} onSignOut={auth.signOut} onLinkGoogle={auth.providers.includes('google.com') ? null : auth.linkGoogle} />
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><ErrorBoundary><Root /></ErrorBoundary></React.StrictMode>)
