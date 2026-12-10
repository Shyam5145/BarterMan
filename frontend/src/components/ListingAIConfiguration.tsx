import { useEffect, useRef, useState } from "react"
import { changeLearnedMemory, deleteLearnedMemory, fetchListingAssistant, previewAssistant,
  type LearnedItem, type ListingAssistantPreferences, type ProductKnowledge } from "../lib/assistant"

type TextKey = Exclude<keyof ProductKnowledge, "purchasePrice" | "custom">
const groups: { label: string; fields: [TextKey, string, number, string?][] }[] = [
  { label: "Product details", fields: [
    ["description", "Detailed description", 800], ["specifications", "Specifications and characteristics", 600],
    ["additional", "Additional product information", 500],
  ] },
  { label: "Condition and what’s included", fields: [
    ["condition", "Current condition", 200, "Like new"], ["damage", "Known defects, scratches or damage", 400],
    ["repairs", "Repair history", 400], ["packaging", "Original packaging", 250],
    ["accessories", "Included accessories", 400], ["receipt", "Original bill or receipt", 250],
    ["warranty", "Warranty details", 400, "6 months remaining"], ["warrantyAsOf", "Warranty details as of", 0],
  ] },
  { label: "History", fields: [
    ["usage", "Usage history", 400], ["story", "Product story", 1200, "I bought these for college and rarely used them."],
    ["reason", "Reason for selling", 300, "I upgraded to another pair."],
  ] },
]
const examples = ["How old is this?", "Why are you selling?", "Is there any damage?", "What accessories are included?", "Is the price negotiable?", "Where can we meet?"]
const dateLabel = (value: string) => new Date(value).toLocaleDateString()
function todayInIndia() {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
  return ["year", "month", "day"].map((type) => parts.find((part) => part.type === type)?.value).join("-")
}
function ageLabel(from: string, today: string) {
  if (!from || from > today) return ""
  const [y, m, d] = from.split("-").map(Number)
  const [ty, tm, td] = today.split("-").map(Number)
  const months = (ty - y) * 12 + tm - m - Number(td < Math.min(d, new Date(Date.UTC(ty, tm, 0)).getUTCDate()))
  const days = Math.round((Date.parse(today) - Date.parse(from)) / 86400000)
  const years = Math.floor(months / 12)
  const rest = months % 12
  if (years) return `${years} year${years === 1 ? "" : "s"}${rest ? ` and ${rest} month${rest === 1 ? "" : "s"}` : ""}`
  if (months) return `${months} month${months === 1 ? "" : "s"}`
  return days ? `${days} day${days === 1 ? "" : "s"}` : "Less than a day"
}

export default function ListingAIConfiguration({ id, value, onChange, learned, onLearned, busy, dirty, rental, exchangeOnly, price, loadError, retry, defaultOpen = false }: {
  id?: string
  value: ListingAssistantPreferences | null
  onChange: (value: ListingAssistantPreferences) => void
  learned: LearnedItem[]
  onLearned: (items: LearnedItem[]) => void
  busy: boolean
  dirty: boolean
  rental: boolean
  exchangeOnly: boolean
  price: number
  loadError?: string
  retry?: () => void
  defaultOpen?: boolean
}) {
  const [question, setQuestion] = useState("")
  const [reply, setReply] = useState<{ text: string; scope: string } | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const section = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (defaultOpen && value) section.current?.scrollIntoView({ block: "start" })
  }, [defaultOpen, Boolean(value)])
  const run = async (work: () => Promise<void>) => {
    setWorking(true)
    setError("")
    setNotice("")
    try { await work() }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not complete the assistant action.") }
    finally { setWorking(false) }
  }

  const floor = rental ? "minRentalPrice" : "minPrice"
  const today = todayInIndia()
  function update<K extends keyof ListingAssistantPreferences>(key: K, next: ListingAssistantPreferences[K]) {
    if (!value) return
    setReply(null)
    onChange({ ...value, [key]: next })
  }
  function setKnowledge<K extends keyof ProductKnowledge>(key: K, next: ProductKnowledge[K]) {
    if (!value) return
    const knowledge = { ...value.knowledge, [key]: next }
    if (key === "age") knowledge.ageAsOf = ""
    if (key === "warranty") knowledge.warrantyAsOf = ""
    update("knowledge", knowledge)
  }
  function promote(item: LearnedItem) {
    if (!value) return
    const key = item.slot?.split(":")[1] ?? ""
    const fields: Partial<Record<string, TextKey>> = {
      product_age: "age", box: "packaging", warranty: "warranty", receipt: "receipt",
      charger: "accessories", cable: "accessories", accessory: "accessories", reason: "reason",
      damage: "damage", condition: "condition",
    }
    const field = fields[key] ?? (item.kind === "condition" && /\b(?:scratch\w*|dent\w*|damage\w*|defect\w*|scuff\w*|wear)\b/i.test(item.value)
      ? "damage" : fields[item.kind])
    const next = { ...value, knowledge: { ...value.knowledge } }
    if (field) {
      if (next.knowledge[field]) { setError("Clear the existing provided field before promoting this fact."); return }
      next.knowledge[field] = item.value
      if (field === "age") next.knowledge.ageAsOf = item.referenceAt?.slice(0, 10) ?? item.learnedAt.slice(0, 10)
      if (field === "warranty") next.knowledge.warrantyAsOf = item.referenceAt?.slice(0, 10) ?? item.learnedAt.slice(0, 10)
    } else if (item.kind === "pickupLocation" || item.kind === "pickupTiming") {
      if (next[item.kind]) { setError("Clear the existing pickup preference before promoting this fact."); return }
      next[item.kind] = item.value
    } else {
      const label = (key || item.kind).replace(/_/g, " ")
      if (next.knowledge.custom.length >= 20 || next.knowledge.custom.some(({ key }) => key.toLowerCase() === label.toLowerCase())) {
        setError("Remove an existing custom detail or give it a different name before promoting this fact.")
        return
      }
      next.knowledge.custom = [...next.knowledge.custom, { key: label, value: item.value }]
    }
    setError("")
    setReply(null)
    onChange(next)
    setNotice("Copied to provided knowledge. Save your changes to confirm it.")
  }

  return <details ref={section} className="seller-panel listing-ai-config" open={defaultOpen || undefined}>
    <summary>AI Assistant Configuration <span className="assistant-help">Optional</span></summary>
    {loadError ? <p role="alert">{loadError} <button type="button" className="ghost-button" onClick={retry}>Retry</button></p>
      : !value ? <p role="status">Loading AI configuration…</p> : <>
        <p className="assistant-help">The assistant may share provided product knowledge with buyers. Keep personal information out of these fields.</p>
        <fieldset className="seller-form-grid" disabled={busy || working}>
          <label className="assistant-check"><input type="checkbox" checked={value.enabled} onChange={(e) => {
            onChange({ ...value, enabled: e.target.checked, autoAccept: e.target.checked && value.autoAccept })
            setReply(null)
          }} /><span>Enable AI assistant for this listing</span></label>
          {!exchangeOnly && <label><span>{rental ? "Private minimum rental rate (₹)" : "Private minimum selling price (₹)"}{!rental && value.enabled ? " · Required" : ""}</span>
            <input type="number" min={1} max={price || 10000000} step={1} value={value[floor] ?? ""}
              onChange={(e) => update(floor, e.target.value ? Number(e.target.value) : null)} />
          </label>}
          {!rental && !exchangeOnly && <>
            <label className="assistant-check"><input type="checkbox" checked={value.autoAccept} disabled={!value.enabled}
              onChange={(e) => update("autoAccept", e.target.checked)} /><span>Automatically accept eligible offers</span></label>
            {value.autoAccept && <label><span>Private auto-accept threshold (₹)</span>
              <input type="number" min={value.minPrice ?? 1} max={price || 10000000} step={1} value={value.autoAcceptThreshold ?? ""}
                placeholder={value.minPrice ? String(value.minPrice) : "Same as minimum price"}
                onChange={(e) => update("autoAcceptThreshold", e.target.value ? Number(e.target.value) : null)} />
              <small>Applies to formal offers in an automatic reply mode. Leaving this blank uses your minimum price.</small>
            </label>}
          </>}
          <label><span>Product age (optional)</span>
            <input maxLength={60} value={value.knowledge.age} placeholder="e.g. 3 months or 1 year"
              onChange={(e) => setKnowledge("age", e.target.value)} />
            {!value.knowledge.age && value.knowledge.purchasedOn && <small>
              Current age from your saved purchase date: {ageLabel(value.knowledge.purchasedOn, today)}.
            </small>}
          </label>
          <label><span>Anything else about your product?</span>
            <textarea rows={4} maxLength={3000} value={value.productNotes} onChange={(e) => update("productNotes", e.target.value)}
              placeholder="Tell your assistant about the product's condition, usage, features, reason for selling, scratches, accessories, warranty or anything a buyer might ask." />
          </label>
          <details className="listing-ai-group">
            <summary>Advanced Settings</summary>
            <div className="seller-form-grid">
          <h3>Assistant preferences</h3>
          <label className="assistant-check"><input type="checkbox" checked={value.learnFromChats} onChange={(e) => update("learnFromChats", e.target.checked)} />
            <span>Learn from conversations about this listing</span></label>
          {!exchangeOnly && <label className="assistant-check"><input type="checkbox" checked={value.negotiable} onChange={(e) => update("negotiable", e.target.checked)} /><span>Allow price negotiation</span></label>}
          {groups.some(({ fields }) => fields.some(([key]) => value.knowledge[key])) || value.knowledge.purchasePrice !== null ? <h3>Previously saved product details</h3> : null}
          {groups.map(({ label, fields }) => <div key={label} className="seller-form-grid">
            <div className="seller-form-grid">
              {fields.filter(([key]) => value.knowledge[key]).map(([key, title, max, placeholder]) => <label key={key}><span>{title}</span>
                {max === 0 ? <input type="date" value={value.knowledge[key]} onChange={(e) => setKnowledge(key, e.target.value)} />
                  : max > 200 ? <textarea rows={2} maxLength={max} placeholder={placeholder} value={value.knowledge[key]} onChange={(e) => setKnowledge(key, e.target.value)} />
                  : <input maxLength={max} placeholder={placeholder} value={value.knowledge[key]} onChange={(e) => setKnowledge(key, e.target.value)} />}
              </label>)}
              {label === "History" && value.knowledge.purchasePrice !== null && <label><span>Original purchase price in ₹ (shared on request)</span>
                <input type="number" min={1} max={10000000} step={1} value={value.knowledge.purchasePrice ?? ""} onChange={(e) => setKnowledge("purchasePrice", e.target.value ? Number(e.target.value) : null)} />
              </label>}
            </div>
          </div>)}
          <div className="seller-form-grid">
            <h3>Custom attributes</h3>
            <div className="seller-form-grid">
              {value.knowledge.custom.map((item, index) => <div className="listing-ai-custom" key={index}>
                {(["key", "value"] as const).map((key) => <label key={key}><span>{key === "key" ? "Attribute" : "Value"}</span>
                  <input maxLength={key === "key" ? 60 : 300} placeholder={key === "key" ? "Battery health" : "92%"} value={item[key]}
                    onChange={(e) => setKnowledge("custom", value.knowledge.custom.map((row, i) => i === index ? { ...row, [key]: e.target.value } : row))} />
                </label>)}
                <button type="button" className="ghost-button" onClick={() => setKnowledge("custom", value.knowledge.custom.filter((_, i) => i !== index))}>Remove</button>
              </div>)}
              <button type="button" className="ghost-button" disabled={value.knowledge.custom.length >= 20} onClick={() =>
                setKnowledge("custom", [...value.knowledge.custom, { key: "", value: "" }])}>Add custom detail</button>
            </div>
          </div>
          <div className="seller-form-grid">
            <h3>Pickup and instructions</h3>
            <div className="seller-form-grid">
              {([
                ["pickupLocation", "Preferred meeting location", 150], ["pickupTiming", "Preferred meeting time", 150],
                ["availability", "Availability", 200], ["buyerInstructions", "Instructions buyers can see", 450],
                ["productInstructions", "Private assistant instructions", 450],
                ["negotiationInstructions", "Private negotiation instructions", 450],
                ["productInfo", "Existing product details", 600],
              ] as const).filter(([key]) => key !== "productInfo" || value.productInfo).map(([key, label, max]) =>
                <label key={key}><span>{label}</span><textarea rows={2} maxLength={max} value={value[key]} onChange={(e) => update(key, e.target.value)} />
                  {key === "negotiationInstructions" && <small>When set, the assistant refers offers to you for review.</small>}
                </label>)}
              <label><span>Pickup or delivery</span><select value={value.delivery} onChange={(e) => update("delivery", e.target.value as ListingAssistantPreferences["delivery"])}>
                <option value="unspecified">Use seller default</option><option value="pickup">Pickup</option>
                <option value="delivery">Delivery</option><option value="either">Either</option>
              </select></label>
            </div>
          </div>
          <div className="seller-form-grid">
            <h3>Learned knowledge</h3>
            <div className="seller-form-grid">
              {!learned.length && <p className="assistant-help">No learned facts for this listing yet.</p>}
              {learned.map((item) => <article className="assistant-learned-row" key={item.id}>
                <strong>{(item.slot?.split(":").at(-1) ?? item.kind).replace(/_/g, " ")}</strong>
                <p>{item.value || "No current value"} · {item.status}</p>
                {item.conflict && <p role="status">Possible conflict with saved provided knowledge. Review both values before changing either one.</p>}
                <small>Learned {dateLabel(item.learnedAt)} · Updated {dateLabel(item.updatedAt)}</small>
                {item.sources[0] && <a href={`/messages?conversation=${encodeURIComponent(item.sources[0].conversationId)}`}>Source conversation</a>}
                {!!item.history?.length && <div><strong>Correction history</strong>
                  <ul>{item.history.map((version, i) => <li key={i}>{version.value} · {dateLabel(version.supersededAt)}</li>)}</ul>
                </div>}
                {editing?.id === item.id ? <div className="assistant-actions">
                  <label>Corrected fact<input maxLength={300} value={editing.value} onChange={(e) => setEditing({ id: item.id, value: e.target.value })} /></label>
                  <button type="button" className="ghost-button" disabled={editing.value.trim().length < 3} onClick={() => void run(async () => {
                    if (!id) return
                    await changeLearnedMemory(item.id, { action: "correct", value: editing.value })
                    onLearned((await fetchListingAssistant(id)).learned)
                    setEditing(null)
                    setNotice("Learned fact corrected.")
                  })}>Save correction</button>
                  <button type="button" className="ghost-button" onClick={() => setEditing(null)}>Cancel</button>
                </div> : <div className="assistant-actions">
                  <button type="button" className="ghost-button" onClick={() => setEditing({ id: item.id, value: item.value })}>Correct</button>
                  <button type="button" className="ghost-button" disabled={item.status === "disabled" && !item.value} onClick={() => void run(async () => {
                    if (!id) return
                    await changeLearnedMemory(item.id, { action: item.status === "disabled" ? "enable" : "disable" })
                    onLearned((await fetchListingAssistant(id)).learned)
                    setNotice("Learned fact updated.")
                  })}>{item.status === "disabled" ? "Enable" : "Disable"}</button>
                  <button type="button" className="ghost-button" onClick={() => void run(async () => {
                    if (!id) return
                    await deleteLearnedMemory(item.id)
                    onLearned((await fetchListingAssistant(id)).learned)
                    setNotice("Learned fact deleted.")
                  })}>Delete</button>
                  <button type="button" className="ghost-button" disabled={!item.value || !["active", "verified"].includes(item.status)} onClick={() => promote(item)}>Copy to provided knowledge</button>
                </div>}
              </article>)}
            </div>
          </div>
          <div className="seller-form-grid">
            <h3>Test AI Assistant</h3>
            <div className="seller-form-grid">
              <p className="assistant-help">{id ? `Uses ${dirty ? "unsaved AI settings and saved listing details" : "saved AI settings and listing details"}. Preview replies stay here.` : "Save the listing as a draft to test the assistant."}</p>
              <label><span>Sample buyer question</span><input maxLength={700} value={question} onChange={(e) => { setQuestion(e.target.value); setReply(null) }} /></label>
              <div className="assistant-actions">{examples.map((example) =>
                <button className="ghost-button" type="button" key={example} onClick={() => { setQuestion(example); setReply(null) }}>{example}</button>)}</div>
              <button type="button" className="primary" disabled={!id || !question.trim()} onClick={() => void run(async () => {
                if (!id) return
                setReply(null)
                const result = await previewAssistant({ listingId: id, message: question, listingPreferences: dirty ? {
                  ...value, knowledge: { ...value.knowledge, custom: value.knowledge.custom.filter(({ key, value }) => key.trim() || value.trim()) },
                } : undefined })
                setReply({ text: result.reply.text, scope: dirty ? "Unsaved AI settings" : "Saved AI settings" })
              })}>{working ? "Working…" : "Generate preview"}</button>
              {reply && <div className="assistant-preview-box assistant-reply" role="status"><small>AI preview · {reply.scope}</small><p>{reply.text || "The assistant would not send a reply."}</p></div>}
            </div>
          </div>
          </div></details>
        </fieldset>
        {error && <p className="assistant-error" role="alert">{error}</p>}
        {notice && <p className="assistant-notice" role="status">{notice}</p>}
      </>}
  </details>
}
