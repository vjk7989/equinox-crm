import { useState } from 'react'
import { ShoppingCart } from 'lucide-react'
import { Tabs } from '../ui/Tabs'
import { TopBar } from '../ui/TopBar'
import { useKeptFocus } from '../ui/useKeptFocus'
import { HeldBillsTab } from './HeldBillsTab'
import { ItemsTab } from './ItemsTab'
import { OrdersTab } from './OrdersTab'
import { QuotesTab } from './QuotesTab'
import { ReceiptsTab } from './ReceiptsTab'
import { RequisitionsTab } from './RequisitionsTab'
import { SettingsTab } from './SettingsTab'
import { StoresTab } from './StoresTab'
import { VendorsTab } from './VendorsTab'
import './procurement.css'

const TABS = [{ id: 'requisitions', label: 'Requisitions' }, { id: 'quotes', label: 'Quotes' }, { id: 'orders', label: 'Orders' }, { id: 'receipts', label: 'Receipts' }, { id: 'stores', label: 'Stores' }, { id: 'vendors', label: 'Vendors' }, { id: 'items', label: 'Items' }, { id: 'held', label: 'Held bills' }, { id: 'settings', label: 'Settings' }] as const
export type PurchaseTab = (typeof TABS)[number]['id']

// The one screen to wire in. Each tab asks the server, which decides who sees what.
export function PurchasePage({ notify }: { notify: (message: string) => void }) {
  const [tab, setTab] = useState<PurchaseTab>('requisitions')
  const page = useKeptFocus<HTMLDivElement>()
  return (
    <>
      <TopBar title="Purchase" icon={<ShoppingCart size={16} />} />
      <div ref={page} className="proc" tabIndex={-1}>
        <Tabs label="Purchase" tabs={[...TABS]} active={tab} onChange={setTab} />
        {tab === 'requisitions' && <RequisitionsTab notify={notify} />}
        {tab === 'quotes' && <QuotesTab notify={notify} />}
        {tab === 'orders' && <OrdersTab notify={notify} />}
        {tab === 'receipts' && <ReceiptsTab notify={notify} />}
        {tab === 'stores' && <StoresTab notify={notify} />}
        {tab === 'vendors' && <VendorsTab notify={notify} />}
        {tab === 'items' && <ItemsTab notify={notify} />}
        {tab === 'held' && <HeldBillsTab notify={notify} />}
        {tab === 'settings' && <SettingsTab notify={notify} />}
      </div>
    </>
  )
}
