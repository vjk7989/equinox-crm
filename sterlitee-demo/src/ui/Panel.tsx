import type { ReactNode } from 'react'
import './display.css'

export const Panel = ({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <section className="ds-panel">
    {(title || actions) && <header className="panel-head">{title && <h3>{title}</h3>}{actions && <div className="panel-actions">{actions}</div>}</header>}
    <div className="panel-body">{children}</div>
  </section>
)
