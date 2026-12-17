import '../options'
import { getFirestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor, requireHr } from './auth'
import { sendMail } from '../gmailApi'
import { fillTemplate, paragraphsOf } from './lettersLib'
import { structureFor } from './payroll'
import { renderLetter, rupees } from './pdf'
import { istDate, loadSettings, toEmployee } from './store'

const isEmail = (value: string) => value.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

// Issues one letter from a template: PDF in Storage, a hr_letters record, and optionally an email with the PDF attached.
export const hrIssueLetter = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  requireHr(actor)
  const data = (request.data ?? {}) as { empId?: unknown; templateId?: unknown; email?: unknown }
  const empId = typeof data.empId === 'string' ? data.empId.trim() : ''
  const templateId = typeof data.templateId === 'string' ? data.templateId.trim() : ''
  if (!empId || !templateId) throw new HttpsError('invalid-argument', 'Employee and template are required')
  const [employeeSnapshot, privateSnapshot, settings] = await Promise.all([db.doc(`hr_employees/${empId}`).get(), db.doc(`hr_private/${empId}`).get(), loadSettings(db)])
  if (!employeeSnapshot.exists) throw new HttpsError('not-found', 'Unknown employee')
  const template = settings.letterTemplates.find(item => item.id === templateId)
  if (!template) throw new HttpsError('not-found', 'Unknown letter template')
  const employee = toEmployee(empId, employeeSnapshot.data() ?? {})
  const wanted = data.email === true ? (employee.email ?? '').toLowerCase() : typeof data.email === 'string' ? data.email.trim().toLowerCase() : ''
  if (wanted && !isEmail(wanted)) throw new HttpsError('invalid-argument', 'Enter a valid email address')
  const entityRow = settings.entities.find(item => item.id === employee.entity) ?? settings.entities[0]
  const structure = structureFor(privateSnapshot.data(), istDate(Date.now()).slice(0, 7))
  const annual = structure ? (structure.basic + structure.hra + structure.allowances.reduce((sum, item) => sum + item.amount, 0)) * 12 : 0
  const today = istDate(Date.now())
  const body = fillTemplate(template.body, {
    name: employee.name, designation: employee.designation ?? '', joinDate: employee.joinDate, entity: entityRow?.name ?? '', ctc: annual ? rupees(annual) : '', lastWorkingDay: employee.lastWorkingDay ?? '', date: today,
  })
  const pdf = await renderLetter(template.name, paragraphsOf(body), entityRow ? { name: entityRow.name, address: entityRow.address } : { name: 'Sterlitee' })

  const ref = db.collection('hr_letters').doc()
  const path = `hr/${empId}/letters/${ref.id}.pdf`
  await getStorage().bucket().file(path).save(Buffer.from(pdf), { contentType: 'application/pdf' })
  const record = { id: ref.id, empId, email: (employee.email ?? '').toLowerCase(), name: employee.name, templateId, title: template.name, path, issuedBy: actor.email, issuedAt: Date.now(), emailedAt: null as number | null, emailedTo: '' }

  if (wanted) {
    try {
      await sendMail(settings.senderEmail, wanted, template.name, `<p>Dear ${employee.name.replace(/[<>&]/g, '')},</p><p>Please find your letter attached.</p><p>${(entityRow?.name ?? 'Sterlitee').replace(/[<>&]/g, '')}</p>`, [{ filename: `${template.name}.pdf`, contentType: 'application/pdf', data: pdf }])
      record.emailedAt = Date.now()
      record.emailedTo = wanted
    } catch (error) {
      console.warn('hrIssueLetter email failed', empId, error)
    }
  }
  await ref.set(record)
  return { id: ref.id, path, emailed: record.emailedAt !== null }
})
