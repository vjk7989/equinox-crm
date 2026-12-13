import { useEffect, useState } from 'react'
import { runScheduledReminders, type ReminderInput } from './whatsappTriggers'

type UseWhatsAppRemindersInput = Omit<ReminderInput, 'author' | 'now'> & { enabled: boolean; authorEmail: string; authorName: string; notify: (message: string) => void }

const RECHECK_MS = 10 * 60 * 1000

export function useWhatsAppReminders(input: UseWhatsAppRemindersInput): void {
  const { enabled, templates, leads, deals, visits, payments, authorEmail, authorName, notify } = input
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(value => value + 1), RECHECK_MS)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!enabled) return
    void runScheduledReminders({ templates, leads, deals, visits, payments, author: { email: authorEmail, name: authorName } }).then(sent => {
      if (sent > 0) notify(`${sent} WhatsApp ${sent === 1 ? 'reminder' : 'reminders'} sent via API (demo)`)
    })
  }, [enabled, templates, leads, deals, visits, payments, authorEmail, authorName, notify, tick])
}
