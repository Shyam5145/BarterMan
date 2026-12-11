import { useCallback, useEffect, useRef, useState } from "react"
import { useRealtime } from "../context/RealtimeContext"
import { formatInr } from "../lib/listings"
import { fetchNextOfferReceipt, updateOfferReceipt, type OfferReceipt, type OfferUpdatedEvent } from "../lib/offers"
import ReceiptPrinter from "./kokonutui/receipt-printer"

export default function BuyerOfferReceipts({ openChat }: { openChat: (id: string) => void }) {
  const { socket } = useRealtime()
  const [receipt, setReceipt] = useState<OfferReceipt | null>(null)
  const requestVersion = useRef(0)
  const dismissing = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const refresh = useCallback(async () => {
    if (dismissing.current) return
    const version = ++requestVersion.current
    try {
      const next = await fetchNextOfferReceipt()
      if (version === requestVersion.current) setReceipt(next)
    } catch {
      // Keep the current state. Reconnect and the next homepage visit retry the query.
    }
  }, [])

  useEffect(() => {
    const onOffer = ({ offer }: OfferUpdatedEvent) => {
      if (offer.status === "accepted") void refresh()
    }
    socket?.on("offer:updated", onOffer)
    socket?.on("connect", refresh)
    window.addEventListener("online", refresh)
    void refresh()
    return () => {
      requestVersion.current++
      socket?.off("offer:updated", onOffer)
      socket?.off("connect", refresh)
      window.removeEventListener("online", refresh)
    }
  }, [socket, refresh])

  if (!receipt) return null
  return <ReceiptDialog key={receipt.id} receipt={receipt} onDismiss={async (chat) => {
    dismissing.current = true
    requestVersion.current++
    try {
      await updateOfferReceipt(receipt.id, "dismiss")
    } finally {
      dismissing.current = false
    }
    if (!mounted.current) return
    setReceipt(null)
    if (chat) openChat(receipt.conversationId)
    void refresh()
  }} />
}

function ReceiptDialog({ receipt, onDismiss }: {
  receipt: OfferReceipt
  onDismiss: (chat: boolean) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    const modal = dialog.current
    if (!modal) return
    modal.showModal()
    const overflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    void updateOfferReceipt(receipt.id, "view").catch(() => {})
    return () => {
      modal.close()
      document.body.style.overflow = overflow
    }
  }, [receipt.id])

  async function dismiss(chat: boolean) {
    if (saving) return
    setSaving(true)
    setError("")
    try {
      await onDismiss(chat)
    } catch {
      setError("Couldn’t dismiss the receipt. Please try again.")
      setSaving(false)
    }
  }

  const saved = receipt.listingPrice === null ? 0 : receipt.listingPrice - receipt.acceptedPrice
  const date = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(receipt.acceptedAt))

  return (
    <dialog ref={dialog} className="offer-receipt-modal" aria-labelledby="offer-receipt-title"
      onCancel={(event) => { event.preventDefault(); void dismiss(false) }}>
      <h2 id="offer-receipt-title">Offer Accepted!</h2>
      <p className="offer-receipt-celebration">
        Congratulations!
        <svg aria-hidden="true" width="26" height="26" viewBox="0 0 32 32" fill="currentColor">
          <circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="2.8"
            strokeLinecap="round" strokeDasharray=".1 3.16" />
          <circle cx="11" cy="12" r="1.65" />
          <circle cx="21" cy="12" r="1.65" />
          <path d="M9.5 18a7.3 7.3 0 0 0 13 0" fill="none" stroke="currentColor" strokeWidth="2.4"
            strokeLinecap="round" strokeDasharray=".1 2.8" />
        </svg>
      </p>
      <ReceiptPrinter merchant="BarterMan" order={receipt.id} autoPrint
        className="h-auto w-full rounded-2xl border-[var(--stone-grey)] bg-[var(--soft-ivory)] dark:bg-[var(--soft-ivory)]">
        <div className="offer-receipt-paper">
          <strong>BarterMan</strong>
          <p>Reference {receipt.id}</p>
          <time dateTime={receipt.acceptedAt}>{date} IST</time>
          <dl>
            <div><dt>Product</dt><dd>{receipt.product}</dd></div>
            <div><dt>Seller</dt><dd>{receipt.sellerName}</dd></div>
            <div><dt>Buyer</dt><dd>{receipt.buyerName}</dd></div>
            <div><dt>Listing price</dt><dd>{receipt.listingPrice === null ? "—" : formatInr(receipt.listingPrice)}</dd></div>
            <div><dt>Accepted offer</dt><dd>{formatInr(receipt.acceptedPrice)}</dd></div>
            {saved > 0 && <div><dt>Amount saved</dt><dd>{formatInr(saved)}</dd></div>}
            <div><dt>Status</dt><dd>Offer Accepted</dd></div>
          </dl>
        </div>
      </ReceiptPrinter>
      {error && <p role="alert">{error}</p>}
      <div className="offer-receipt-actions">
        <button type="button" className="forest-button" disabled={saving} onClick={() => void dismiss(true)}>Chat with seller</button>
        <button type="button" className="outline-button" disabled={saving} onClick={() => void dismiss(false)}>Done</button>
      </div>
    </dialog>
  )
}
