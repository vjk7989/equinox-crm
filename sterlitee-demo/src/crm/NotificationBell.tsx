import { useState } from 'react'
import { Bell } from 'lucide-react'
import { fmtDT } from '../data/util'
import { markRead, notificationHash, notificationLabel, unreadCount, useNotifications } from './notifications'

export function NotificationBell({ email, notify, onOpen }: { email: string; notify: (message: string) => void; onOpen: () => void }) {
  const notifications = useNotifications(email)
  const [open, setOpen] = useState(false)
  const unread = unreadCount(notifications)
  return (
    <div className="ws-wrap" style={{ position: 'relative', marginBottom: 8 }}>
      <button type="button" className="btn wide" aria-haspopup="menu" aria-expanded={open} aria-label={`Notifications, ${unread} unread`} onClick={() => setOpen(value => !value)}><Bell size={14} />Notifications{unread > 0 && <b style={{ marginLeft: 6 }}>{unread}</b>}</button>
      {open && <div className="menu" role="menu" style={{ top: '100%', bottom: 'auto', margin: '4px 0 0', maxHeight: 320, overflowY: 'auto' }}>
        {notifications.length === 0 && <div className="muted" style={{ padding: 8 }}>No notifications</div>}
        {notifications.map(item => <button key={item.id} type="button" role="menuitem" className={'menu-i' + (item.read ? '' : ' on')} onClick={() => { setOpen(false); onOpen(); void markRead(item.id).catch(() => notify("Couldn't update the notification")); location.hash = notificationHash(item) }}><span>{item.title}</span><small>{[notificationLabel(item), item.at ? fmtDT(item.at) : ''].filter(Boolean).join(' · ')}</small></button>)}
      </div>}
    </div>
  )
}
