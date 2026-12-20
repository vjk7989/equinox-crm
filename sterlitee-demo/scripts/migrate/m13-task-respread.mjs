// M13: re-spreads overdue backfilled tasks so each executive gets a workable day. Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
// Only Open tasks with backfilled:true and start in the past move. Per executive: max 12 a day, working days only (Mon-Sat),
// 20-minute slots inside the admin's follow-up window (crm_settings.scheduling.followUpWindow, default 10:00-18:00 IST).
// start/end only; calSync is left alone (calendarSync re-syncs). Done tasks are never touched. Reports hold counts and ids, no names.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm13-task-respread'
export const BY = 'system:m13'
export const MAX_PER_DAY = 12
export const DEFAULT_WINDOW = { startHour: 10, endHour: 18, slotMinutes: 20 }
const WORKING_DAYS = [1, 2, 3, 4, 5, 6]
const IST_MS = 330 * 60_000
const DAY_MS = 86_400_000
const FALLBACK_MINUTES = 30

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

export function windowFrom(scheduling) {
  const raw = scheduling?.followUpWindow ?? {}
  const whole = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : -1)
  const startHour = whole(raw.startHour, 0, 23)
  const endHour = whole(raw.endHour, 1, 24)
  const slotMinutes = whole(raw.slotMinutes, 5, 240)
  return startHour >= 0 && endHour > startHour && slotMinutes > 0 && slotMinutes <= (endHour - startHour) * 60 ? { startHour, endHour, slotMinutes } : DEFAULT_WINDOW
}

/** Pure. `count` slot start times (Date) for one executive, from `now`, on working days only. */
export function slotsFor(count, now, window = DEFAULT_WINDOW, maxPerDay = MAX_PER_DAY, workingDays = WORKING_DAYS, held = []) {
  // `held` = start times (ms) of the exec's other open tasks: those slots are taken and those tasks count toward the daily cap.
  const taken = new Set(held)
  const heldPerDay = new Map()
  for (const time of held) { const day = Math.floor((time + IST_MS) / DAY_MS); heldPerDay.set(day, (heldPerDay.get(day) ?? 0) + 1) }
  const slotMs = window.slotMinutes * 60_000
  const perDay = Math.min(maxPerDay, Math.floor(((window.endHour - window.startHour) * 60) / window.slotMinutes))
  const out = []
  let dayStart = Math.floor((now.getTime() + IST_MS) / DAY_MS) * DAY_MS
  for (let guard = 0; out.length < count && guard < 400; guard += 1, dayStart += DAY_MS) {
    if (!workingDays.includes(new Date(dayStart).getUTCDay())) continue
    const first = dayStart + window.startHour * 3_600_000
    let room = perDay - (heldPerDay.get(dayStart / DAY_MS) ?? 0)
    for (let slot = 0; slot < perDay && room > 0 && out.length < count; slot += 1) {
      const local = first + slot * slotMs
      if (local - IST_MS > now.getTime() && !taken.has(local - IST_MS)) { out.push(new Date(local - IST_MS)); room -= 1 }
    }
  }
  return out
}

export function buildPlan({ tasks, crmSettings }, now = new Date()) {
  const window = windowFrom(crmSettings?.doc?.scheduling)
  const overdue = tasks.filter(task => task.data.status === 'Open' && task.data.backfilled === true && new Date(task.data.start).getTime() < now.getTime())
  const moving = new Set(overdue.map(task => task.id))
  const heldBy = new Map()
  for (const task of tasks) {
    const time = new Date(task.data.start).getTime()
    if (moving.has(task.id) || task.data.status !== 'Open' || !(time >= now.getTime())) continue
    const key = String(task.data.execEmail ?? '').trim().toLowerCase()
    heldBy.set(key, [...(heldBy.get(key) ?? []), time])
  }
  const groups = new Map()
  for (const task of overdue) {
    const key = String(task.data.execEmail ?? '').trim().toLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), task])
  }
  const report = { window, maxPerDay: MAX_PER_DAY, candidates: overdue.length, execs: groups.size, perExecPerDay: {}, moved: [], skipped: { badDates: 0 } }
  const writes = []
  let n = 0
  for (const [key, list] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    n += 1
    list.sort((a, b) => String(a.data.start).localeCompare(String(b.data.start)) || a.id.localeCompare(b.id))
    const slots = slotsFor(list.length, now, window, MAX_PER_DAY, WORKING_DAYS, heldBy.get(key) ?? [])
    const days = {}
    list.forEach((task, index) => {
      const start = slots[index]
      const oldSpan = new Date(task.data.end).getTime() - new Date(task.data.start).getTime()
      const span = Number.isFinite(oldSpan) && oldSpan > 0 ? oldSpan : FALLBACK_MINUTES * 60_000
      const day = new Date(start.getTime() + IST_MS).toISOString().slice(0, 10)
      days[day] = (days[day] ?? 0) + 1
      report.moved.push({ id: task.id, exec: `exec-${n}`, start: start.toISOString() })
      writes.push(patch(`crm_tasks/${task.id}`, { start: start.toISOString(), end: new Date(start.getTime() + span).toISOString(), updatedBy: BY }))
    })
    report.perExecPerDay[`exec-${n}`] = days
  }
  return { report, writes }
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [tasks, crmSettings] = await Promise.all([client.list('crm_tasks', ['status', 'backfilled', 'start', 'end', 'execEmail']), client.get('shared_documents/crm_settings')])
    return buildPlan({ tasks, crmSettings })
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`overdue backfilled open tasks: ${report.candidates}, executives: ${report.execs}, window: ${JSON.stringify(report.window)}`)
  console.log(`per exec per day: ${JSON.stringify(report.perExecPerDay)}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
