// Validates data/*.json and copies it into public/data/. Run: node progress/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(import.meta.url))
const rd = (f) => JSON.parse(readFileSync(join(root, 'data', f), 'utf8'))
const errs = []
const bad = (m) => errs.push(m)
const str = (v) => typeof v === 'string' && v.trim() !== ''

const cl = rd('checklist.json')
const ids = new Set()
if (!str(cl.updated) || Number.isNaN(Date.parse(cl.updated))) bad('checklist.updated must be an ISO date-time')
const ST = ['done', 'in-testing', 'blocked', 'planned']
for (const s of cl.sections ?? []) {
  if (!str(s.id) || !str(s.title)) bad(`section needs id and title: ${s.id}`)
  for (const i of s.items ?? []) {
    if (!str(i.id) || ids.has(i.id)) bad(`bad or duplicate item id ${i.id}`)
    ids.add(i.id)
    if (!str(i.title)) bad(`${i.id}: title`)
    if (!ST.includes(i.status)) bad(`${i.id}: status ${i.status}`)
    if (i.status === 'blocked' && !str(i.needed)) bad(`${i.id}: blocked needs "needed"`)
    if (i.status === 'planned' && !str(i.phase)) bad(`${i.id}: planned needs phase`)
  }
}
const bl = rd('blockers.json')
for (const b of bl.blockers ?? []) {
  if (!str(b.title) || !str(b.needed)) bad(`blocker ${b.id}: title and needed`)
  for (const x of b.items ?? []) if (!ids.has(x)) bad(`blocker ${b.id}: unknown item ${x}`)
}
const up = rd('updates.json')
for (const u of up) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(u.date)) bad(`update date ${u.date}`)
  for (const i of u.items ?? []) {
    if (!str(i.title) || !str(i.area)) bad(`update ${u.date}: title and area`)
    if (!['live', 'in-testing'].includes(i.status)) bad(`update ${u.date}: status ${i.status}`)
  }
}
if (errs.length) { console.error(errs.join('\n')); process.exit(1) }
mkdirSync(join(root, 'public', 'data'), { recursive: true })
for (const [f, v] of [['checklist.json', cl], ['blockers.json', bl], ['updates.json', up]])
  writeFileSync(join(root, 'public', 'data', f), JSON.stringify(v) + '\n')
console.log(`ok: ${ids.size} items, ${bl.blockers.length} blockers, ${up.length} update days`)
