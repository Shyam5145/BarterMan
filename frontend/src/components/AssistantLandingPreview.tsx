import { useEffect, useState } from "react"
import { fetchListings, primaryImageUrl } from "../lib/listings"
import type { Listing } from "../types/listing"

export default function AssistantLandingPreview() {
  const [listing, setListing] = useState<Listing | null>(null)
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    fetchListings({ sort: "newest", limit: 1 }).then(({ items }) => {
      if (!active) return
      setListing(items[0] ?? null)
      setStatus("ready")
    }).catch(() => { if (active) setStatus("error") })
    return () => { active = false }
  }, [attempt])

  const cover = listing && primaryImageUrl(listing)

  return <div className="assistant-landing-preview">
    {status === "loading" ? <p role="status">Loading a marketplace listing…</p> :
      status === "error" ? <div role="alert">
        <p>Couldn’t load a marketplace listing.</p>
        <button className="ghost-button" type="button" onClick={() => { setStatus("loading"); setAttempt((n) => n + 1) }}>Try again</button>
      </div> : listing ? <>
        <div className="ai-chat-item">
          {cover && <img src={cover} alt="" loading="lazy" />}
          <div><strong>{listing.title}</strong><span>Campus listing preview</span></div>
        </div>
        <div className="assistant-landing-sample" aria-label="Example conversation">
          <div className="ai-chat-message buyer-message">
            <small>Buyer · sample</small>
            <p>Hi! Is this listing still available?</p>
          </div>
          <div className="ai-chat-message assistant-message">
            <small>Seller assistant · preview</small>
            <p>{listing.availability || "The seller can confirm availability."}</p>
          </div>
        </div>
      </> : <p>No active marketplace listings for this example yet.</p>}
  </div>
}
