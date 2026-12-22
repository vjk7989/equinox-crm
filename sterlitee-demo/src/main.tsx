import React, { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { reloadOnStale } from './lazyPage'
import { ChangePassword, Login } from './auth/Login'
import { useGoogleAuth } from './auth/googleAuth'
import { logEvent } from './auth/activityLog'
import { DESK_REFUSED, useDeskRole } from './gre/useDeskRole'
import './styles/tokens.css'
import './styles.css'
import './styles/mobile-shell.css'
import './styles/mobile-record.css'
import './styles/mobile-admin.css'
import './styles/dialog.css'
import './styles/crm-core.css'
import { applyStoredTheme } from './theme'
import { ErrorBoundary, startMonitoring } from './monitoring'
import { isPortalHash, usePortalClaim } from './portal/portalClient'
import { securitySettings } from '../functions/src/security/securitySettingsLib'
import { HEARTBEAT_MS, useSession } from './auth/session'
import { greConfig } from './gre/greApi'
import { auth as firebaseAuth } from './firebase'
const PortalApp = lazy(() => import('./portal/PortalApp').then(module => ({ default: module.PortalApp }), reloadOnStale))
const PartnerApp = lazy(() => import('./portal/PartnerApp').then(module => ({ default: module.PartnerApp }), reloadOnStale))
const GreDeskApp = lazy(() => import('./gre/GreDeskApp').then(module => ({ default: module.GreDeskApp }), reloadOnStale))
applyStoredTheme()
startMonitoring()

type Auth = ReturnType<typeof useGoogleAuth>

// Desk accounts get only the desk; every other role gets the CRM unchanged.
function Signed({ auth, onRefused }: { auth: Auth; onRefused: (message: string) => void }) {
  const [attempt, setAttempt] = useState(0)
  const role = useDeskRole(auth.email, attempt)
  const refused = role === 'refused'
  // The desk cannot read crm_settings, so its limits come with greConfig; until then, or without them, it is exempt.
  const [desk] = useState(() => ({ security: securitySettings(undefined) }))
  useEffect(() => {
    if (role !== 'desk' || !firebaseAuth.currentUser?.uid) return
    // Read again on the heartbeat, so a changed deskTimeout applies without a reload.
    const load = () => { greConfig().then(config => { desk.security = securitySettings((config as { security?: unknown }).security) }, () => {}) }
    load()
    const timer = setInterval(load, HEARTBEAT_MS)
    return () => clearInterval(timer)
  }, [role, desk])
  useSession(role === 'desk', () => (desk.security.deskTimeout ? desk.security : null), () => void auth.signOut())
  useEffect(() => {
    if (refused) { onRefused(DESK_REFUSED); void auth.signOut() }
    else if (role !== 'loading') onRefused('')
    if (role === 'desk') logEvent('login', { email: auth.email, role: 'GRE Desk', detail: 'Username sign-in' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role])
  if (role === 'loading' || refused) return null
  if (role === 'error') return <div role="alert" style={{ padding: 24 }}><p>Could not check your account. Check the connection and try again.</p><button onClick={() => setAttempt(attempt + 1)}>Retry</button> <button onClick={() => void auth.signOut()}>Sign out</button></div>
  if (role === 'desk') return <Suspense fallback={null}><GreDeskApp onSignOut={() => void auth.signOut()} /></Suspense>
  return <App email={auth.email} onSignOut={auth.signOut} onLinkGoogle={auth.passwordOnly || auth.providers.includes('google.com') ? null : auth.linkGoogle} passwordOnly={auth.passwordOnly} onSetOwnLogin={auth.setOwnLogin} />
}

function Root() {
  const auth = useGoogleAuth()
  const [refusal, setRefusal] = useState('')
  if (auth.status === 'loading') return null
  if (auth.status === 'signedOut') return <Login error={auth.error || refusal} onSignIn={() => void auth.signIn()} onSignInWithLogin={auth.signInWithLogin} />
  if (auth.mustChangePassword) return <ChangePassword error={auth.error} onChange={auth.changePassword} onSignOut={() => void auth.signOut()} />
  return <Signed auth={auth} onRefused={setRefusal} />
}

// A portal token (portalCustomerId or portalPartnerId claim) never reaches the staff app, whatever the address says.
function PortalGate({ children }: { children: ReactNode }) {
  const [hash, setHash] = useState(window.location.hash)
  useEffect(() => { const onHash = () => setHash(window.location.hash); window.addEventListener('hashchange', onHash); return () => window.removeEventListener('hashchange', onHash) }, [])
  const portalToken = usePortalClaim()
  if (portalToken === 'partner') return <Suspense fallback={null}><PartnerApp /></Suspense>
  if (portalToken === null) return null
  if (portalToken || isPortalHash(hash)) return <Suspense fallback={null}><PortalApp /></Suspense>
  return <>{children}</>
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><ErrorBoundary><PortalGate><Root /></PortalGate></ErrorBoundary></React.StrictMode>)
