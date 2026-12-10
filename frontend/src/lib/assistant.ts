import { apiRequest } from "./api"

export const tones = ["friendly", "casual", "professional", "concise"] as const
export type Tone = (typeof tones)[number]

export type AssistantPreferences = {
  enabled: boolean
  consent: boolean
  autoLearn: boolean
  mode: "manual" | "offline" | "automatic"
  tone: Tone | null
  instructions: string
  pickupLocation: string
  pickupTiming: string
  delivery: "unspecified" | "pickup" | "delivery" | "either"
  negotiate: boolean
}

export type ProductKnowledge = {
  age: string; ageAsOf: string; purchasedOn: string; description: string; specifications: string
  condition: string; usage: string; story: string; reason: string; damage: string; repairs: string
  packaging: string; accessories: string; warranty: string; warrantyAsOf: string; receipt: string
  purchasePrice: number | null; additional: string; custom: { key: string; value: string }[]
}

export type ListingAssistantPreferences = {
  enabled: boolean
  minPrice: number | null
  minRentalPrice: number | null
  negotiable: boolean
  autoAccept: boolean
  autoAcceptThreshold: number | null
  learnFromChats: boolean
  productNotes: string
  productNotesAsOf: string
  pickupLocation: string
  availability: string
  productInfo: string
  buyerInstructions: string
  pickupTiming: string
  delivery: AssistantPreferences["delivery"]
  negotiationInstructions: string
  productInstructions: string
  knowledge: ProductKnowledge
}

export const emptyListingAssistant: ListingAssistantPreferences = {
  enabled: false, minPrice: null, minRentalPrice: null, negotiable: false, pickupLocation: "", availability: "",
  autoAccept: false, autoAcceptThreshold: null, learnFromChats: true, productNotes: "", productNotesAsOf: "",
  productInfo: "", buyerInstructions: "", pickupTiming: "", delivery: "unspecified",
  negotiationInstructions: "", productInstructions: "",
  knowledge: { age: "", ageAsOf: "", purchasedOn: "", description: "", specifications: "", condition: "", usage: "",
    story: "", reason: "", damage: "", repairs: "", packaging: "", accessories: "", warranty: "", warrantyAsOf: "",
    receipt: "", purchasePrice: null, additional: "", custom: [] },
}

export type MemoryItem = {
  id: string
  kind: "tone" | "pickupLocation" | "pickupTiming" | "discount" | "faq"
  value: string
  topic?: string
  approved: boolean
}

export type LearnedItem = {
  id: string
  kind: MemoryItem["kind"] | "details" | "condition" | "availability" | "delivery" | "expression" | "negotiation"
  listingId: string | null
  value: string
  status: "active" | "learning" | "verified" | "disabled" | "outdated"
  slot?: string
  conflict?: boolean
  evidenceCount?: number
  referenceAt?: string
  history?: { value: string; supersededAt: string }[]
  confidence?: "explicit" | "recurring" | "seller_verified" | "insufficient"
  learnedAt: string
  updatedAt: string
  sources: { messageId: string; listingId: string; conversationId: string; at: string; statement?: string; buyerQuestion?: string }[]
}

export type AssistantOverview = {
  available: boolean
  preferences: AssistantPreferences
  memory: MemoryItem[]
  learned: LearnedItem[]
  learning: { lastAnalysedAt?: string | null; pendingThreads: number; retryingThreads: number }
  stats: { replies: number; conversations: number; negotiations: number }
}

export type AssistantThreadState = {
  consent: boolean
  paused?: boolean
  failed?: boolean
  generating?: boolean
  draft?: { id: string; text: string; topic: string } | null
}
export type AssistantTypingEvent = { conversationId: string; jobId: string; isTyping: boolean }
type PreviewReply = { text: string; source: "rules" | "gemini" }

const base = "/assistant"
const listing = (id: string) => `${base}/listings/${encodeURIComponent(id)}`
const thread = (id: string) => `${base}/conversations/${encodeURIComponent(id)}`

export const fetchAssistant = () => apiRequest<AssistantOverview>(base)
export const saveAssistant = (body: AssistantPreferences) =>
  apiRequest<{ preferences: AssistantPreferences }>(`${base}/settings`, { method: "PUT", body })
export const fetchListingAssistant = (id: string) =>
  apiRequest<{ preferences: ListingAssistantPreferences; learned: LearnedItem[] }>(listing(id))
export const saveListingAssistant = (id: string, body: ListingAssistantPreferences) =>
  apiRequest<{ preferences: ListingAssistantPreferences }>(listing(id), { method: "PUT", body })
export const previewAssistant = (body: {
  listingId: string
  message: string
  preferences?: AssistantPreferences
  listingPreferences?: ListingAssistantPreferences
}) => apiRequest<{ reply: PreviewReply }>(`${base}/preview`, { method: "POST", body })
export const editMemory = (id: string, body: Pick<MemoryItem, "value" | "approved">) =>
  apiRequest<{ memory: MemoryItem[] }>(`${base}/memory/${encodeURIComponent(id)}`, { method: "PATCH", body })
export const deleteMemory = (id: string) =>
  apiRequest<{ memory: MemoryItem[] }>(`${base}/memory/${encodeURIComponent(id)}`, { method: "DELETE" })
export const changeLearnedMemory = (id: string, body: { action: "disable" | "enable" } | { action: "correct"; value: string }) =>
  apiRequest<{ learned: LearnedItem[] }>(`${base}/learned/${encodeURIComponent(id)}`, { method: "PATCH", body })
export const deleteLearnedMemory = (id: string) =>
  apiRequest<{ learned: LearnedItem[] }>(`${base}/learned/${encodeURIComponent(id)}`, { method: "DELETE" })
export const clearLearnedMemory = () => apiRequest<{ learned: LearnedItem[]; memory: MemoryItem[] }>(`${base}/learned`, { method: "DELETE" })
export const fetchAssistantThread = (id: string) => apiRequest<AssistantThreadState>(thread(id))
export const changeAssistantThread = (id: string, body: { consent: boolean } | { paused: boolean }) =>
  apiRequest<AssistantThreadState>(thread(id), { method: "PATCH", body })
export const reviewAssistantDraft = (id: string, draftId: string, body: { action: "approve"; text: string; remember: boolean } | { action: "reject" }) =>
  apiRequest<AssistantThreadState>(`${thread(id)}/replies/${encodeURIComponent(draftId)}`, { method: "POST", body })
