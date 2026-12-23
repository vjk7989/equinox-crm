import { Component, createElement, type ErrorInfo, type ReactNode } from 'react'
import { UnlessUpdated } from './UpdateBar'
import { getPerformance } from 'firebase/performance'
import { httpsCallable } from 'firebase/functions'
import { app, functions } from './firebase'

const MAX_PER_HOUR = 20
const HOUR_MS = 3_600_000
const sent: number[] = []

// Client-side throttle so a render loop cannot flood the callable; the server scrubs personal data.
export function reportClientError(error: unknown, extra = ''): void {
  const now = Date.now()
  while (sent.length && now - sent[0] > HOUR_MS) sent.shift()
  if (sent.length >= MAX_PER_HOUR) return
  sent.push(now)
  const caught = error instanceof Error ? error : new Error(String(error))
  void httpsCallable(functions, 'logClientError')({
    message: caught.message || caught.name,
    stack: (extra ? `${extra}\n` : '') + (caught.stack ?? ''),
    page: window.location.pathname,
    ua: navigator.userAgent,
    release: import.meta.env.VITE_RELEASE ?? import.meta.env.MODE,
  }).catch(() => undefined)
}

export function startMonitoring(): void {
  try {
    getPerformance(app)
  } catch {
    // Performance monitoring is optional (unsupported browsers, blocked scripts).
  }
  window.addEventListener('error', event => reportClientError(event.error ?? event.message))
  window.addEventListener('unhandledrejection', event => reportClientError(event.reason))
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    reportClientError(error, info.componentStack ?? '')
  }
  render() {
    return this.state.failed ? createElement(UnlessUpdated, null, createElement('div', { className: 'empty', role: 'alert' }, 'Something went wrong. Reload the page to continue.')) : this.props.children
  }
}
