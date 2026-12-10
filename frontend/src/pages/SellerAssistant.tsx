import { useEffect, useState, type FormEvent } from "react"
import {
  changeLearnedMemory, clearLearnedMemory, deleteLearnedMemory, deleteMemory, editMemory, fetchAssistant, fetchListingAssistant, previewAssistant, saveAssistant, saveListingAssistant, tones,
  type AssistantOverview, type AssistantPreferences, type LearnedItem, type ListingAssistantPreferences, type MemoryItem,
} from "../lib/assistant"
import { useRealtime } from "../context/RealtimeContext"
import type { Listing } from "../types/listing"

const modeLabels = { manual: "Manual approval", offline: "Offline", automatic: "Automatic" }
const memoryLabel = {
  tone: "Communication style", pickupLocation: "Pickup location", pickupTiming: "Pickup timing",
  discount: "Discount preference", faq: "Saved answer",
  details: "Product details", condition: "Condition", availability: "Availability",
  delivery: "Delivery", expression: "Common expression", negotiation: "Negotiation behaviour",
}
const instructions = "Google Gemini may process relevant messages, listing details and your reply preferences to generate replies. Google may use free-tier inputs to improve its products. Buyers must opt in before their chat is processed."

function MemoryRow({ item, busy, onSave, onDelete }: {
  item: MemoryItem
  busy: boolean
  onSave: (value: string, approved: boolean) => void
  onDelete: () => void
}) {
  const [value, setValue] = useState(item.value)
  const options = item.kind === "tone" ? tones : item.kind === "discount" ? ["small", "moderate", "flexible"] : null
  return (
    <div className="assistant-memory-row">
      <label>
        <span>{memoryLabel[item.kind]}{item.topic ? ` · ${item.topic}` : ""}</span>
        {options ? (
          <select value={value} onChange={(event) => setValue(event.target.value)}>
            {options.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        ) : <input maxLength={item.kind === "faq" ? 300 : 150} value={value} onChange={(event) => setValue(event.target.value)} />}
      </label>
      <div className="assistant-actions">
        <button className="ghost-button" disabled={busy || !value.trim()} onClick={() => onSave(value, true)}>
          {item.approved ? "Save" : "Approve"}
        </button>
        {item.approved && <button className="ghost-button" disabled={busy} onClick={() => onSave(value, false)}>Stop using</button>}
        <button className="ghost-button" disabled={busy} onClick={onDelete}>Delete</button>
      </div>
    </div>
  )
}

const confidenceLabels = {
  explicit: "Direct seller statement",
  recurring: "Repeated across conversations",
  seller_verified: "Verified by you",
  insufficient: "Collecting evidence",
}
const memoryStatus = { active: "In use", verified: "In use", learning: "Learning", disabled: "Disabled", outdated: "Outdated" }
const memoryDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

function LearnedRow({ item, listings, busy, change, remove }: {
  item: LearnedItem
  listings: Listing[]
  busy: boolean
  change: (body: Parameters<typeof changeLearnedMemory>[1]) => void
  remove: () => void
}) {
  const [value, setValue] = useState(item.value)
  const [editing, setEditing] = useState(false)
  const listing = listings.find(({ id }) => id === item.listingId)
  const source = item.sources[0]
  const sourceListing = source && listings.find(({ id }) => id === source.listingId)
  const options = item.kind === "tone" ? tones
    : item.kind === "discount" ? ["small", "moderate", "flexible"]
      : item.kind === "expression" ? ["yep", "sure thing", "no worries", "thanks", "happy to help"] : null
  return (
    <article className="assistant-learned-row">
      <div className="assistant-actions">
        <strong>{item.slot?.startsWith("detail:") ? item.slot.slice(7).replace(/_/g, " ")
          : item.kind === "negotiation" ? `Offers · ${item.slot?.split(":")[1]?.replace(/_/g, " ")}`
            : memoryLabel[item.kind]}</strong>
        <span className="seller-status-badge">{memoryStatus[item.status]}</span>
      </div>
      <small>{item.listingId ? listing?.title || "Listing unavailable" : "Seller preference"} · {item.confidence ? confidenceLabels[item.confidence] : "Unverified"}</small>
      {item.value && <p>{item.value}</p>}
      {source?.buyerQuestion && <p><strong>Buyer asked</strong> {source.buyerQuestion}</p>}
      {source?.statement && <p><strong>You replied</strong> {source.statement}</p>}
      <div className="assistant-learned-source">
        <small>Learned {memoryDate.format(new Date(item.learnedAt))}</small>
        <small>Updated {memoryDate.format(new Date(item.updatedAt))} · {item.evidenceCount ?? item.sources.length} recorded sources</small>
        {source && <a href={`/messages?conversation=${encodeURIComponent(source.conversationId)}`}>
          Source conversation{sourceListing?.title ? ` · ${sourceListing.title}` : ""}
        </a>}
      </div>
      {Boolean(item.history?.length) && <details>
        <summary>Correction history</summary>
        <ul>{item.history?.map((version, index) => (
          <li key={index}>{version.value} · superseded {memoryDate.format(new Date(version.supersededAt))}</li>
        ))}</ul>
      </details>}
      {editing ? (
        <form className="seller-form-grid" onSubmit={(event) => { event.preventDefault(); change({ action: "correct", value }) }}>
          <label><span>Corrected {memoryLabel[item.kind].toLowerCase()}</span>
            {options ? <select value={value} onChange={(event) => setValue(event.target.value)}>
              {options.map((option) => <option value={option} key={option}>{option}</option>)}
            </select> : <textarea value={value} maxLength={300} onChange={(event) => setValue(event.target.value)} />}
          </label>
          <div className="assistant-actions">
            <button className="ghost-button" disabled={busy || value.trim().length < 3} type="submit">Save correction</button>
            <button className="ghost-button" type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="assistant-actions">
          {item.kind !== "negotiation" && <button className="ghost-button" disabled={busy} onClick={() => setEditing(true)}>Correct</button>}
          {item.status === "disabled"
            ? <button className="ghost-button" disabled={busy || !item.value} onClick={() => change({ action: "enable" })}>Enable</button>
            : <button className="ghost-button" disabled={busy} onClick={() => change({ action: "disable" })}>Disable</button>}
          <button className="ghost-button" disabled={busy} onClick={remove}>Delete</button>
        </div>
      )}
    </article>
  )
}

export default function SellerAssistant({ initialListingId, listings, listingsState, listingsError, onOpenListingAI }: {
  initialListingId: string
  listings: Listing[]
  listingsState: "loading" | "ready" | "error"
  listingsError: string
  onOpenListingAI: (id: string) => void
}) {
  const { socket } = useRealtime()
  const [overview, setOverview] = useState<AssistantOverview | null>(null)
  const [preferences, setPreferences] = useState<AssistantPreferences | null>(null)
  const [listingId, setListingId] = useState(initialListingId)
  const [listingPrefs, setListingPrefs] = useState<ListingAssistantPreferences | null>(null)
  const [sample, setSample] = useState("")
  const [preview, setPreview] = useState<{ text: string; source: "rules" | "gemini" } | null>(null)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [listingError, setListingError] = useState("")
  const [notice, setNotice] = useState("")
  const [reload, setReload] = useState(0)
  const [reloadListing, setReloadListing] = useState(0)
  const [memoryFilter, setMemoryFilter] = useState("all")
  const selected = listings.find((listing) => listing.id === listingId)
  const rental = selected?.listingType === "for_rent"
  const priceField = rental ? "minRentalPrice" : "minPrice"

  useEffect(() => {
    let active = true
    fetchAssistant().then((data) => {
      if (active) {
        setOverview(data)
        setPreferences(data.preferences)
      }
    }).catch((failure: Error) => { if (active) setError(failure.message) })
    return () => { active = false }
  }, [reload])

  useEffect(() => {
    if (!socket) return
    let active = true
    const refresh = () => {
      fetchAssistant().then((data) => {
        if (active) setOverview((previous) => previous && { ...previous, stats: data.stats, memory: data.memory, learned: data.learned, learning: data.learning })
      }).catch(() => {})
    }
    socket.on("assistant:changed", refresh)
    return () => {
      active = false
      socket.off("assistant:changed", refresh)
    }
  }, [socket])

  useEffect(() => {
    if (!listingId) return
    let active = true
    fetchListingAssistant(listingId).then(({ preferences: data }) => {
      if (active) setListingPrefs(data)
    }).catch((failure: Error) => { if (active) setListingError(failure.message) })
    return () => { active = false }
  }, [listingId, reloadListing])

  const update = <K extends keyof AssistantPreferences>(key: K, value: AssistantPreferences[K]) => {
    setPreferences((previous) => previous && { ...previous, [key]: value })
    setNotice("")
    setPreview(null)
  }
  const updateListing = <K extends keyof ListingAssistantPreferences>(key: K, value: ListingAssistantPreferences[K]) => {
    setListingPrefs((previous) => previous && { ...previous, [key]: value })
    setNotice("")
    setPreview(null)
  }

  const run = async (operation: string, action: () => Promise<void>, success = "") => {
    setBusy(operation)
    setError("")
    setNotice("")
    try {
      await action()
      setNotice(success)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That change could not be completed.")
    } finally {
      setBusy("")
    }
  }

  const saveSettings = (event: FormEvent) => {
    event.preventDefault()
    if (!preferences) return
    void run("settings", async () => {
      const { preferences: saved } = await saveAssistant(preferences)
      setPreferences(saved)
      setOverview((previous) => previous && { ...previous, preferences: saved })
    }, "Assistant settings saved.")
  }

  const saveListing = (event: FormEvent) => {
    event.preventDefault()
    if (!listingPrefs || !listingId) return
    void run("listing", async () => {
      const { preferences: saved } = await saveListingAssistant(listingId, listingPrefs)
      setListingPrefs(saved)
    }, "Listing settings saved.")
  }

  const tryPreview = (event: FormEvent) => {
    event.preventDefault()
    if (!preferences || !listingPrefs || !listingId) return
    setPreview(null)
    void run("preview", async () => {
      const { reply } = await previewAssistant({ listingId, message: sample, preferences, listingPreferences: listingPrefs })
      setPreview(reply)
    })
  }

  const learnedScope = memoryFilter === "seller" || overview?.learned?.some(({ listingId }) => listingId === memoryFilter)
    ? memoryFilter : "all"
  const visibleLearned = overview?.learned?.filter((item) => learnedScope === "all" ||
    (learnedScope === "seller" ? !item.listingId : item.listingId === learnedScope)) ?? []
  const updateLearned = (learned: LearnedItem[]) => setOverview((previous) => previous && { ...previous, learned })
  const updateMemory = (items: MemoryItem[]) => setOverview((previous) => previous && { ...previous, memory: items })

  return (
    <div className="seller-dashboard-section assistant-dashboard">
      <div className="seller-section-header">
        <h1>AI Seller Assistant</h1>
        {overview && <span className="seller-status-badge">
          {overview.preferences.enabled ? `On · ${modeLabels[overview.preferences.mode]}` : "Off"}
        </span>}
      </div>
      {error && <p className="assistant-error" role="alert">{error}</p>}
      {notice && <p className="assistant-notice" role="status">{notice}</p>}
      {!overview || !preferences ? (
        <section className="seller-panel">
          {error ? <button className="ghost-button" onClick={() => { setError(""); setReload((count) => count + 1) }}>Try again</button>
            : <p role="status">Loading assistant…</p>}
        </section>
      ) : (
        <>
          {!overview.available && <p className="assistant-notice">Gemini is not configured. The assistant can still answer common questions from listing facts.</p>}
          <dl className="assistant-stats">
            <div><dt>Replies generated</dt><dd>{overview.stats.replies}</dd></div>
            <div><dt>Conversations assisted</dt><dd>{overview.stats.conversations}</dd></div>
            <div><dt>Negotiations handled</dt><dd>{overview.stats.negotiations}</dd></div>
          </dl>
          <div className="seller-two-column-layout">
            <section className="seller-panel">
              <div className="seller-panel-header"><h2>Assistant settings</h2></div>
              <form onSubmit={saveSettings}>
                <fieldset className="seller-form-grid" disabled={Boolean(busy)}>
                  <label className="assistant-check">
                    <input type="checkbox" checked={preferences.enabled} disabled={!preferences.consent}
                      onChange={(event) => update("enabled", event.target.checked)} />
                    <span>Enable assistant</span>
                  </label>
                  <label>
                    <span>Response mode</span>
                    <select value={preferences.mode} onChange={(event) => update("mode", event.target.value as AssistantPreferences["mode"])}>
                      <option value="manual">Manual approval</option>
                      <option value="offline">Offline</option>
                      <option value="automatic">Automatic</option>
                    </select>
                    <small>{{
                      manual: "Review suggestions in Messages before they are sent.",
                      offline: "Reply on enabled listings when you have no connected BarterMan tabs.",
                      automatic: "Reply on enabled listings even when you’re online.",
                    }[preferences.mode]}</small>
                  </label>
                  <label>
                    <span>Communication style</span>
                    <select value={preferences.tone ?? ""} onChange={(event) => update("tone", (event.target.value || null) as AssistantPreferences["tone"])}>
                      <option value="">Use learned preference (friendly by default)</option>
                      {tones.map((tone) => <option key={tone} value={tone}>{tone[0].toUpperCase() + tone.slice(1)}</option>)}
                    </select>
                  </label>
                  <label><span>Reply instructions</span><textarea maxLength={600} value={preferences.instructions}
                    onChange={(event) => update("instructions", event.target.value)} /></label>
                  <label><span>Preferred pickup location</span><input maxLength={150} value={preferences.pickupLocation}
                    onChange={(event) => update("pickupLocation", event.target.value)} /></label>
                  <label><span>Preferred pickup timing</span><input maxLength={150} value={preferences.pickupTiming}
                    onChange={(event) => update("pickupTiming", event.target.value)} /></label>
                  <label>
                    <span>Pickup or delivery</span>
                    <select value={preferences.delivery} onChange={(event) => update("delivery", event.target.value as AssistantPreferences["delivery"])}>
                      <option value="unspecified">Ask the seller</option><option value="pickup">Pickup</option>
                      <option value="delivery">Delivery</option><option value="either">Either</option>
                    </select>
                  </label>
                  <label className="assistant-check"><input type="checkbox" checked={preferences.negotiate}
                    onChange={(event) => update("negotiate", event.target.checked)} /><span>Allow price negotiation</span></label>
                  <label className="assistant-check">
                    <input type="checkbox" checked={preferences.consent} onChange={(event) => {
                      setPreferences({ ...preferences, consent: event.target.checked, enabled: event.target.checked && preferences.enabled, autoLearn: event.target.checked && preferences.autoLearn })
                      setPreview(null)
                      setNotice("")
                    }} />
                    <span>I agree to Gemini processing. <small>{instructions}</small></span>
                  </label>
                  <label className="assistant-check">
                    <input type="checkbox" checked={preferences.autoLearn} disabled={!preferences.consent}
                      onChange={(event) => update("autoLearn", event.target.checked)} />
                    <span>Learn automatically from my chats
                      <small>Gemini reviews batches of your new replies in chats where the buyer has opted in.</small>
                    </span>
                  </label>
                  <button className="primary" type="submit">{busy === "settings" ? "Saving…" : "Save assistant settings"}</button>
                </fieldset>
              </form>
            </section>

            <div className="assistant-stack">
              <section className="seller-panel">
                <div className="seller-panel-header"><h2>Listing settings</h2></div>
                {listingsState === "loading" ? <p role="status">Loading listings…</p>
                  : listingsState === "error" ? <p role="alert">{listingsError}</p>
                    : listings.length === 0 ? <p>Create a listing in Seller Hub to configure or preview the assistant.</p>
                      : (
                        <div className="seller-form-grid">
                          <label>
                            <span>Listing</span>
                            <select value={listingId} disabled={Boolean(busy)} onChange={(event) => {
                              setListingId(event.target.value)
                              setListingPrefs(null)
                              setPreview(null)
                              setListingError("")
                              setNotice("")
                            }}>
                              <option value="">Select a listing</option>
                              {listings.map((item) => <option key={item.id} value={item.id}>{item.title || "Untitled listing"}</option>)}
                            </select>
                          </label>
                          {listingError && <div role="alert">
                            <p>{listingError}</p>
                            <button className="ghost-button" onClick={() => { setListingError(""); setReloadListing((count) => count + 1) }}>Try again</button>
                          </div>}
                          {selected && !listingPrefs && !listingError && <p role="status">Loading listing settings…</p>}
                          {selected && listingPrefs && (
                            <form onSubmit={saveListing}>
                              <button type="button" className="ghost-button" onClick={() => onOpenListingAI(selected.id)}>Open full AI Configuration</button>
                              <fieldset className="seller-form-grid" disabled={Boolean(busy)}>
                                <label className="assistant-check"><input type="checkbox" checked={listingPrefs.enabled}
                                  onChange={(event) => updateListing("enabled", event.target.checked)} /><span>Enable for this listing</span></label>
                                <label className="assistant-check"><input type="checkbox" checked={listingPrefs.negotiable}
                                  onChange={(event) => updateListing("negotiable", event.target.checked)} /><span>Price is negotiable</span></label>
                                <label>
                                  <span>{rental ? "Private minimum rental rate (₹)" : "Private minimum selling price (₹)"}</span>
                                  <input type="number" min={1} max={Math.min(10_000_000, (rental ? selected.rentalPrice : selected.price) ?? 10_000_000)}
                                    step={1} value={listingPrefs[priceField] ?? ""} onChange={(event) => updateListing(priceField, event.target.value === "" ? null : event.target.valueAsNumber)} />
                                </label>
                                <label><span>Pickup location</span><input maxLength={150} value={listingPrefs.pickupLocation} placeholder={selected.pickupLocation}
                                  onChange={(event) => updateListing("pickupLocation", event.target.value)} /></label>
                                <label><span>Availability</span><input maxLength={200} value={listingPrefs.availability} placeholder={selected.availability}
                                  onChange={(event) => updateListing("availability", event.target.value)} /></label>
                                <label><span>Product details buyers can see</span><textarea maxLength={600} value={listingPrefs.productInfo}
                                  onChange={(event) => updateListing("productInfo", event.target.value)} /></label>
                                <label><span>Additional instructions for buyers</span><textarea maxLength={450} value={listingPrefs.buyerInstructions}
                                  onChange={(event) => updateListing("buyerInstructions", event.target.value)} /></label>
                                <button className="primary" type="submit">{busy === "listing" ? "Saving…" : "Save listing settings"}</button>
                              </fieldset>
                            </form>
                          )}
                        </div>
                      )}
              </section>
              <section className="seller-panel">
                <div className="seller-panel-header"><h2>Test a reply</h2></div>
                <form onSubmit={tryPreview}>
                  <fieldset className="seller-form-grid" disabled={Boolean(busy) || !selected || !listingPrefs || !preferences.consent}>
                    <label><span>Sample buyer message</span><textarea required maxLength={700} value={sample}
                      placeholder="Would you take ₹1,200?" onChange={(event) => { setSample(event.target.value); setPreview(null) }} /></label>
                    <button className="primary" type="submit" disabled={!sample.trim()}>{busy === "preview" ? "Generating…" : "Generate preview"}</button>
                  </fieldset>
                </form>
                <p className="assistant-help">Uses your current form settings. Preview replies stay here. Select a listing and agree to Gemini processing to test.</p>
                {preview && <div className="assistant-preview-box assistant-reply" role="status">
                  <small>{preview.source === "gemini" ? "Gemini-assisted preview" : "Rule-based preview"}</small>
                  <p>{preview.text}</p>
                </div>}
              </section>
            </div>
          </div>

          <section className="seller-panel">
            <div className="seller-panel-header assistant-memory-header">
              <h2>What your assistant has learned</h2>
              <button className="ghost-button" disabled={Boolean(busy)}
                onClick={() => {
                  if (!window.confirm("Clear learned memory for all your listings and seller preferences?")) return
                  void run("memory", async () => {
                    const { learned, memory } = await clearLearnedMemory()
                    updateLearned(learned)
                    updateMemory(memory)
                  }, "Learned memory cleared.")
                }}>Clear learned memory</button>
            </div>
            <p className="assistant-help">
              {overview.preferences.autoLearn ? "Automatic learning is on. Product facts stay with their listing. Seller preferences need repeated evidence."
                : "Automatic learning is off. You can turn it on in Assistant settings."}
            </p>
            {overview.learning && <p className="assistant-help">
              {overview.learning.lastAnalysedAt ? `Last analysed ${memoryDate.format(new Date(overview.learning.lastAnalysedAt))}. ` : "No analysis completed yet. "}
              {overview.learning.pendingThreads} chats pending · {overview.learning.retryingThreads} awaiting retry
            </p>}
            {(overview.learned?.length ?? 0) > 0 && (
              <label className="assistant-memory-filter">
                <span>Memory scope</span>
                <select value={learnedScope} onChange={(event) => setMemoryFilter(event.target.value)}>
                  <option value="all">All memory</option><option value="seller">Seller preferences</option>
                  {[...new Set((overview.learned ?? []).flatMap((item) => item.listingId ? [item.listingId] : []))].map((id) => (
                    <option key={id} value={id}>{listings.find((item) => item.id === id)?.title || "Listing unavailable"}</option>
                  ))}
                </select>
              </label>
            )}
            {visibleLearned.map((item) => <LearnedRow key={`${item.id}:${item.updatedAt}`} item={item}
              listings={listings} busy={Boolean(busy)}
              change={(body) => void run("memory", async () => {
                const { learned } = await changeLearnedMemory(item.id, body)
                updateLearned(learned)
              }, "Memory updated.")}
              remove={() => void run("memory", async () => {
                const { learned } = await deleteLearnedMemory(item.id)
                updateLearned(learned)
              }, "Memory deleted.")} />)}
            {!visibleLearned.length && <p className="assistant-help">No learned facts in this view yet.</p>}
            {overview.memory.length > 0 && <details className="assistant-previous-memory">
              <summary>Previously saved preferences</summary>
              <p className="assistant-help">Older saved answers without a source listing are available here for review.</p>
              {overview.memory.map((item) => (
                <MemoryRow key={`${item.id}:${item.value}`} item={item} busy={Boolean(busy)}
                  onSave={(value, approved) => void run("memory", async () => {
                    const { memory } = await editMemory(item.id, { value, approved })
                    updateMemory(memory)
                  }, "Preference updated.")}
                  onDelete={() => void run("memory", async () => {
                    const { memory } = await deleteMemory(item.id)
                    updateMemory(memory)
                  }, "Preference removed.")} />
              ))}
            </details>}
          </section>
        </>
      )}
    </div>
  )
}
