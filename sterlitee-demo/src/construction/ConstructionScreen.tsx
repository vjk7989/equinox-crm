import type { ComponentProps } from 'react'
import { ErrorBoundary } from '../monitoring'
import { Construction } from './Construction'

// The one screen to wire in: a failure here leaves the rest of the app standing.
export const ConstructionScreen = (props: ComponentProps<typeof Construction>) => <ErrorBoundary><Construction {...props} /></ErrorBoundary>
