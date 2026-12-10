import { useEffect, useState, type FormEvent } from "react"
import { fetchListings, formatInr, formatListingPrice, primaryImageUrl } from "../lib/listings"
import type { Listing } from "../types/listing"

const questions = [
  { id: "price", text: "How much is it?" },
  { id: "condition", text: "What condition is it in?" },
  { id: "pickup", text: "Where can I pick it up?" },
] as const

type Question = (typeof questions)[number]

function answer(topic: Question["id"], listing: Listing) {
  switch (topic) {
    case "price": {
      const price = listing.listingType === "for_rent" ? listing.rentalPrice : listing.price
      if (!price) return listing.exchangeFor ? "This listing is open to exchange." : "The seller hasn’t listed a price."
      return `The listed ${listing.listingType === "for_rent" ? "rental rate" : "price"} is ${formatListingPrice(listing)}.`
    }
    case "condition":
      return listing.condition ? `The seller lists it in ${listing.condition.toLowerCase()} condition.` : "The seller hasn’t listed the condition."
    case "pickup":
      return listing.pickupLocation ? `The listing says pickup is at ${listing.pickupLocation}. Confirm the details with the seller.` : "The seller hasn’t listed a pickup location."
  }
}

function answerMessage(message: string, listing: Listing) {
  const text = message.toLowerCase()
  if (/\b(?:offer|discount|negotiable)\b|^\s*₹?\s*\d[\d,]*\s*\?\s*$/.test(text)) return "Use the Offer tab to try an amount in this demo."
  if (/\b(?:price|cost|rate|how much)\b/.test(text)) return answer("price", listing)
  if (/\b(?:condition|damage|scratches|used|like new)\b/.test(text)) return answer("condition", listing)
  if (/\b(?:pickup|pick (?:it )?up|meet|collect|where)\b/.test(text)) return answer("pickup", listing)
  if (/\b(?:available|availability|still for sale)\b/.test(text)) return listing.availability || "This listing is active. The seller can confirm availability."
  if (/\b(?:details|tell me about|description|features)\b/.test(text) && listing.description.trim()) return listing.description
  if (/^\s*(?:hi|hello|hey)[!.?\s]*$/.test(text)) return "Hi! Ask me about the price, condition or pickup."
  return "I don’t have an answer for that in this preview. Try asking about the price, condition, or pickup."
}

const demoLimit = 2
const maxOffer = 10_000_000

export default function AssistantLandingPreview({ onSignUp, onViewProduct }: {
  onSignUp: () => void
  onViewProduct: (id: string) => void
}) {
  const [listing, setListing] = useState<Listing | null>(null)
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [attempt, setAttempt] = useState(0)
  const [tab, setTab] = useState<"message" | "offer">("message")
  const [message, setMessage] = useState("")
  const [amount, setAmount] = useState("")
  const [exchanges, setExchanges] = useState<{ text: string; reply: string }[]>([])
  const [interactive, setInteractive] = useState(false)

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
  const canOffer = Boolean(listing && (listing.listingType === "for_rent" ? listing.rentalPrice : listing.price))
  const finished = exchanges.length >= demoLimit
  const numericAmount = Number(amount)
  const validAmount = Number.isInteger(numericAmount) && numericAmount > 0 && numericAmount <= maxOffer

  function addExchange(text: string, reply: string) {
    setExchanges((current) => current.length < demoLimit ? [...current, { text, reply }] : current)
  }

  function submitMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const clean = message.trim()
    if (!listing || !clean || finished) return
    addExchange(clean, answerMessage(clean, listing))
    setMessage("")
  }

  function submitOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canOffer || !validAmount || finished) return
    addExchange(`Preview offer: ${formatInr(numericAmount)}`, "In a real chat, the seller or their assistant would review this offer.")
    setAmount("")
  }

  return <div className="assistant-landing-preview" id="assistant-landing-demo">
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
        <div className="ai-chat-footer">
          <span>Example conversation · not connected to a live assistant</span>
          <button type="button" className="assistant-preview-toggle" aria-expanded={interactive}
            onClick={() => setInteractive((open) => !open)}>
            {interactive ? "Close demo" : "Try it yourself"}
          </button>
        </div>
        {interactive && <div className="assistant-landing-interactive">
          {!finished && <>
            <div className="assistant-landing-questions" role="group" aria-label="Demo interaction type">
              <button type="button" className="ghost-button" aria-pressed={tab === "message"} onClick={() => setTab("message")}>Message</button>
              <button type="button" className="ghost-button" aria-pressed={tab === "offer"} onClick={() => setTab("offer")}>Offer</button>
            </div>
            {tab === "message" ? <form className="assistant-landing-compose" onSubmit={submitMessage}>
              <div className="assistant-landing-questions" role="group" aria-label="Try a preset buyer question">
                {questions.map((question) => <button type="button" className="ghost-button" key={question.id}
                  onClick={() => addExchange(question.text, answer(question.id, listing))}>{question.text}</button>)}
              </div>
              <label htmlFor="assistant-demo-message">Ask about this listing</label>
              <div>
                <input id="assistant-demo-message" value={message} maxLength={250} placeholder="Type a message"
                  onChange={(event) => setMessage(event.target.value)} />
                <button className="forest-button" type="submit" disabled={!message.trim()}>Send</button>
              </div>
            </form> : canOffer ? <form className="assistant-landing-compose" onSubmit={submitOffer}>
              <label htmlFor="assistant-demo-offer">Offer amount in ₹</label>
              <div>
                <input id="assistant-demo-offer" type="number" min={1} max={maxOffer} step={1} value={amount}
                  placeholder="Enter an amount" onChange={(event) => setAmount(event.target.value)} />
                <button className="forest-button" type="submit" disabled={!validAmount}>Try offer</button>
              </div>
            </form> : <p>This listing has no price for a demo offer. Try a message instead.</p>}
          </>}
          <div aria-live="polite">
            {exchanges.map(({ text, reply }, index) => <div className="assistant-landing-exchange" key={index}>
              <div className="ai-chat-message buyer-message"><small>You</small><p>{text}</p></div>
              <div className="ai-chat-message assistant-message"><small>Sample assistant reply</small><p>{reply}</p></div>
            </div>)}
            {finished && <div className="assistant-landing-next">
              <strong>You’ve tried both demo turns</strong>
              <p>Sign up to message the seller or open the product page for more details.</p>
              <div className="assistant-landing-questions">
                <button className="forest-button" type="button" onClick={onSignUp}>Sign up</button>
                <button className="ghost-button" type="button" onClick={() => onViewProduct(listing.id)}>View product</button>
              </div>
            </div>}
          </div>
          {exchanges.length < demoLimit && <p className="assistant-help">{demoLimit - exchanges.length} demo {exchanges.length ? "turn" : "turns"} left. Messages and offers stay in this preview.</p>}
        </div>}
      </> : <p>No active marketplace listings to try yet.</p>}
  </div>
}
