import { useCallback, useEffect, useState } from 'react'
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore'
import { db } from '../firebase'
import { useCrmSettings } from '../crm/crmSettings'
import { campaignLabel, changeText, istTime, kindLabel, newestFirst, parseAlert, parseAudit, resultKind, resultLabel, sourceLabel, valueText, type AlertRow, type AuditRow } from '../crm/metaAlertsClient'
import { SkeletonRows } from '../ui'
import '../styles/pages.css'
import { LoadError } from '../ui/LoadError'

const CHIP = { ok: 'c-green', warn: 'c-orange', bad: 'c-red' } as const
type Feed<TRow> = { rows: TRow[]; state: 'loading' | 'ready' | 'error' }

function useFeed<TRow>(name: string, max: number, parse: (id: string, data: Record<string, unknown>) => TRow): Feed<TRow> & { retry: () => void } {
  const [feed, setFeed] = useState<Feed<TRow>>({ rows: [], state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => { setFeed({ rows: [], state: 'loading' }); setAttempt(count => count + 1) }, [])
  useEffect(() => {
    const source = query(collection(db, name), orderBy('at', 'desc'), limit(max))
    return onSnapshot(source, snapshot => setFeed({ rows: snapshot.docs.map(row => parse(row.id, row.data())), state: 'ready' }), () => setFeed({ rows: [], state: 'error' }))
    // parse is a module-level function
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, max, attempt])
  return { ...feed, retry }
}

export function MetaAlerts({ isAdmin = false }: { isAdmin?: boolean }) {
  const { metaManage } = useCrmSettings()
  const alerts = useFeed<AlertRow>('meta_alerts', 100, parseAlert)
  const audit = useFeed<AuditRow>('meta_audit', 50, parseAudit)
  const a = metaManage.alerts
  const mode = (flag: boolean) => (flag ? 'pauses automatically' : 'warns only')
  return (<>
    <div className="pad">
      <section aria-label="Alert settings">
        {a.enabled ? (
          <p className="muted">
            Warns when daily spend reaches ₹{a.dailySpendCap.toLocaleString('en-IN')} ({mode(a.autoPauseOnCap)}) or cost per lead rises {a.cplJumpPct}% above the last {a.cplBaselineDays} days ({mode(a.autoPauseOnCplJump)}).
            {isAdmin && <> <a href="#/settings/crm/meta-manage">Change in Settings</a></>}
          </p>
        ) : (
          <p className="muted">Spend alerts are off.{isAdmin && <> <a href="#/settings/crm/meta-manage">Turn on in Settings</a></>}</p>
        )}
      </section>

      <h3>Alerts</h3>
      {alerts.state === 'loading' && <SkeletonRows label="Loading alerts" rows={4} />}
      {alerts.state === 'error' && <LoadError message="Couldn't load the alerts." onRetry={alerts.retry} />}
      {alerts.state === 'ready' && !alerts.rows.length && <div className="empty">No alerts yet. You'll see one here when spend or cost per lead crosses your limits.</div>}
      {alerts.state === 'ready' && alerts.rows.length > 0 && (
        <><div className="tbl-wrap wa-table">
          <table className="tbl small">
            <thead><tr><th>Time (IST)</th><th>Alert</th><th>Campaign</th><th>Value vs limit</th><th>Details</th></tr></thead>
            <tbody>{newestFirst(alerts.rows).map(row => (
              <tr key={row.id}>
                <td>{istTime(row.at)}</td>
                <td><span className="chip c-orange"><i />{kindLabel(row.kind)}</span>{row.autoPaused && <> <span className="chip c-red"><i />Auto-paused</span></>}</td>
                <td>{campaignLabel(row)}</td>
                <td>{valueText(row)}</td>
                <td>{row.text}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <ul className="rc-list wa-cards">{newestFirst(alerts.rows).map(row => (
          <li key={row.id} className="rc"><div className="rc-h"><b>{campaignLabel(row)}</b><span className="chip c-orange"><i />{kindLabel(row.kind)}</span></div>
            <div className="rc-m"><span>{istTime(row.at)}</span>{row.autoPaused && <span className="chip c-red"><i />Auto-paused</span>}</div><div>{valueText(row)}</div>{row.text && <small className="muted">{row.text}</small>}</li>
        ))}</ul></>
      )}

      <h3>Recent changes</h3>
      {audit.state === 'loading' && <SkeletonRows label="Loading recent changes" rows={4} />}
      {audit.state === 'error' && <LoadError message="Couldn't load the recent changes." onRetry={audit.retry} />}
      {audit.state === 'ready' && !audit.rows.length && <div className="empty">No changes made from the CRM yet.</div>}
      {audit.state === 'ready' && audit.rows.length > 0 && (
        <><div className="tbl-wrap wa-table">
          <table className="tbl small">
            <thead><tr><th>Time (IST)</th><th>Who</th><th>What</th><th>Change</th><th>Result</th><th>Source</th></tr></thead>
            <tbody>{newestFirst(audit.rows).map(row => (
              <tr key={row.id}>
                <td>{istTime(row.at)}</td>
                <td>{row.by}</td>
                <td>{row.objectName}</td>
                <td>{changeText(row)}</td>
                <td><span className={'chip ' + CHIP[resultKind(row.result)]}><i />{resultLabel(row.result)}</span>{row.error && <small className="muted" style={{ display: 'block' }}>{row.error}</small>}</td>
                <td>{sourceLabel(row.source)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <ul className="rc-list wa-cards">{newestFirst(audit.rows).map(row => (
          <li key={row.id} className="rc"><div className="rc-h"><b>{row.objectName}</b><span className={'chip ' + CHIP[resultKind(row.result)]}><i />{resultLabel(row.result)}</span></div>
            <div>{changeText(row)}</div>{row.error && <small className="muted">{row.error}</small>}<div className="rc-m"><span>{istTime(row.at)}</span><span>{row.by}</span><span>{sourceLabel(row.source)}</span></div></li>
        ))}</ul></>
      )}
    </div>
  </>)
}
