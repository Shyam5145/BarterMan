import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { fetchWishlistIds, removeFromWishlist, saveToWishlist } from "../lib/wishlist"
import { useAuth } from "./AuthContext"

/** What happened when a heart was clicked. "sign-in" means nobody is signed in yet. */
export type WishlistToggleResult = "saved" | "removed" | "sign-in" | "error"

type WishlistValue = {
  savedIds: ReadonlySet<string>
  count: number
  isSaved: (listingId: string) => boolean
  toggle: (listingId: string) => Promise<WishlistToggleResult>
  /** Message from the last failed save or remove, for the page to show. */
  error: string
  loadStatus: "idle" | "loading" | "ready" | "error"
  retry: () => void
  clearError: () => void
}

const WishlistContext = createContext<WishlistValue | null>(null)

/** The signed-in student's saved listings, stored in MongoDB and shared by every heart in the app. */
export function WishlistProvider({ children }: { children: ReactNode }) {
  const { status, user } = useAuth()
  const userId = status === "ready" ? user?.id : undefined
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState("")
  const [loadStatus, setLoadStatus] = useState<WishlistValue["loadStatus"]>("idle")
  const [reloadKey, setReloadKey] = useState(0)
  const requestScope = useRef<Set<string> | null>(null)
  const retry = useCallback(() => setReloadKey((key) => key + 1), [])

  useLayoutEffect(() => {
    setSavedIds(new Set())
    setError("")
    setLoadStatus(userId ? "loading" : "idle")
    if (!userId) return
    const pending = new Set<string>()
    requestScope.current = pending
    fetchWishlistIds()
      .then((ids) => {
        if (requestScope.current !== pending) return
        setSavedIds(new Set(ids))
        setLoadStatus("ready")
      })
      .catch(() => {
        if (requestScope.current === pending) setLoadStatus("error")
      })
    return () => { requestScope.current = null }
  }, [userId, reloadKey])

  const toggle = useCallback(
    async (listingId: string): Promise<WishlistToggleResult> => {
      if (!userId) return "sign-in"
      const pending = requestScope.current
      if (loadStatus !== "ready" || !pending) return "error"
      if (pending.has(listingId)) return savedIds.has(listingId) ? "saved" : "removed"
      const willSave = !savedIds.has(listingId)
      const apply = (save: boolean) =>
        setSavedIds((previous) => {
          const next = new Set(previous)
          if (save) next.add(listingId)
          else next.delete(listingId)
          return next
        })

      pending.add(listingId)
      apply(willSave) // optimistic
      setError("")
      try {
        if (willSave) await saveToWishlist(listingId)
        else await removeFromWishlist(listingId)
        return willSave ? "saved" : "removed"
      } catch (cause) {
        if (requestScope.current === pending) {
          apply(!willSave)
          setError(cause instanceof Error ? cause.message : "We couldn't update your wishlist.")
        }
        return "error"
      } finally {
        pending.delete(listingId)
      }
    },
    [userId, savedIds, loadStatus],
  )

  const isSaved = useCallback((listingId: string) => savedIds.has(listingId), [savedIds])
  const clearError = useCallback(() => setError(""), [])

  const value = useMemo(
    () => ({ savedIds, count: savedIds.size, isSaved, toggle, error, clearError, loadStatus, retry }),
    [savedIds, isSaved, toggle, error, clearError, loadStatus, retry],
  )
  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>
}

export function useWishlist() {
  const value = useContext(WishlistContext)
  if (!value) throw new Error("useWishlist must be used inside WishlistProvider")
  return value
}
