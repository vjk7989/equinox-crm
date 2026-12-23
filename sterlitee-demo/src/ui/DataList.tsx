import type { ReactNode } from 'react'
import { EmptyState } from './EmptyState'
import { LoadError } from './LoadError'
import { SkeletonCards, SkeletonRows } from './Skeleton'
import { LoadMore, useVisibleRows } from './useVisibleRows'
import './display.css'

export type DataColumn<Row> = { key: string; header: string; render: (row: Row) => ReactNode; sortable?: boolean }
export type DataSort = { key: string; dir: 'asc' | 'desc' }
type DataListProps<Row> = {
  rows: Row[]
  columns: DataColumn<Row>[]
  rowKey: (row: Row) => string
  loading?: boolean
  error?: { message: string; onRetry: () => void }
  empty: { message: string; action?: { label: string; onClick: () => void } }
  onOpen?: (row: Row) => void
  sort?: DataSort
  onSort?: (key: string) => void
  label: string
}

const isColumn = <Row,>(col: DataColumn<Row> | undefined): col is DataColumn<Row> => !!col

// Draws 50 rows at a time (useVisibleRows).
export function DataList<Row>(props: DataListProps<Row>) {
  const paged = useVisibleRows(props.rows)
  return <DataListView {...props} rows={paged.visible} footer={<LoadMore {...paged} />} />
}

// Table from 601px, cards at 600px and below (display.css switches them). Holds no state.
export function DataListView<Row>({ rows, columns, rowKey, loading, error, empty, onOpen, sort, onSort, label, footer }: DataListProps<Row> & { footer?: ReactNode }) {
  if (error) return <LoadError message={error.message} onRetry={error.onRetry} />
  if (loading) return <><div className="dl-wide"><SkeletonRows /></div><div className="dl-narrow"><SkeletonCards /></div></>
  if (!rows.length) return <EmptyState message={empty.message} action={empty.action} />
  const open = (row: Row) => onOpen ? { tabIndex: 0, onClick: () => onOpen(row), onKeyDown: (event: React.KeyboardEvent) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen(row) } } } : {}
  const [first, ...rest] = columns as (DataColumn<Row> | undefined)[]
  return (
    <>
      <div className="dl-wide tbl-wrap">
        <table className="tbl" aria-label={label}>
          <thead><tr>{columns.map(col => {
            const active = sort?.key === col.key
            const ariaSort = col.sortable ? (active ? (sort?.dir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined
            return <th key={col.key} aria-sort={ariaSort}>{col.sortable && onSort ? <button type="button" className="dl-sort" onClick={() => onSort(col.key)}>{col.header}</button> : col.header}</th>
          })}</tr></thead>
          <tbody>{rows.map(row => <tr key={rowKey(row)} className={onOpen ? 'dl-open' : undefined} {...open(row)}>{columns.map(col => <td key={col.key}>{col.render(row)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="dl-narrow dl-cards" role="group" aria-label={label}>
        {rows.map(row => (
          <div key={rowKey(row)} className={'card' + (onOpen ? ' dl-open' : '')} role={onOpen ? 'button' : undefined} {...open(row)}>
            {first && <div className="dl-title">{first.render(row)}</div>}
            {rest.filter(isColumn).map(col => {
              const value = col.render(row)
              return value === '' ? null : <div key={col.key} className="dl-field"><span>{col.header}</span><span>{value}</span></div>
            })}
          </div>
        ))}
      </div>
      {footer}
    </>
  )
}
