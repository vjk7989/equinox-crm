import { NameText } from './mask'
import { useState } from 'react'
import { Bell } from 'lucide-react'
import { fmtDT } from '../data/util'
import { markRead, notificationHash, notificationLabel, unreadCount, useNotifications } from './notifications'

export function NotificationBell({ email, notify, onOpen }: { email: string; notify: (message: string) => void; onOpen: () => void }) {
  const notifications = useNotifications(email)
  const [open, setOpen] = useState(false)
  const unread = unreadCount(notifications)
  return (
    <div className="ws-wrap bell-wrap">
      <button type="button" className="btn wide" aria-haspopup="menu" aria-expanded={open} aria-label={`Notifications, ${unread} unread`} onClick={() => setOpen(value => !value)}><Bell size={14} /><span className="nav-l">Notifications</span>{unread > 0 && <b className="bell-count">{unread}</b>}</button>
      {open && <div className="menu menu-down menu-bell" role="menu">
        {notifications.length === 0 && <div className="muted menu-empty">No notifications</div>}
        {notifications.map(item => <button key={item.id} type="button" role="menuitem" className={'menu-i' + (item.read ? '' : ' on')} onClick={() => { setOpen(false); onOpen(); void markRead(item.id).catch(() => notify("Couldn't update the notification")); location.hash = notificationHash(item) }}><span><NameText value={item.title} /></span><small>{[notificationLabel(item), item.at ? fmtDT(item.at) : ''].filter(Boolean).join(' · ')}</small></button>)}
      </div>}
    </div>
  )
}
