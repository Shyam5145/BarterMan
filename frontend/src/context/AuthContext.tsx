import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  linkWithCredential,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
  type Auth,
  type User as FirebaseUser,
} from "firebase/auth"
import { ApiError, apiRequest } from "@/lib/api"
import { describeAuthError } from "@/lib/auth-errors"
import { formatDomainList, isEmailAllowed } from "@/lib/email-domains"
import { firebaseAuth, isFirebaseConfigured } from "@/lib/firebase"
import type { AppUser, ProfileDetails } from "@/types/user"

/**
 * loading       – checking Firebase / syncing with the API
 * sync-error    – Firebase is signed in, but Barterman session sync needs a retry
 * signed-out    – no Firebase user
 * unverified     – email/password account whose email isn't verified yet
 * needs-password – new Google sign-up that hasn't created a Barterman password yet
 * needs-profile  – signed in, but Complete Profile hasn't been saved
 * ready          – signed in with a complete MongoDB profile
 */
export type AuthStatus = "loading" | "sync-error" | "signed-out" | "unverified" | "needs-password" | "needs-profile" | "ready"

type RegisterInput = { name: string; email: string; password: string }

type AuthContextValue = {
  status: AuthStatus
  user: AppUser | null
  firebaseUser: FirebaseUser | null
  isConfigured: boolean
  allowedEmailDomains: string[]
  /** Known colleges by email domain, used to fill in the college on Complete Profile. */
  collegesByDomain: Record<string, string>
  /** Error from the last session sync (for example, a non-college email). Shown on the sign-in screen. */
  authError: string
  retrySession: () => void
  clearAuthError: () => void
  signInWithGoogle: () => Promise<void>
  signInWithEmail: (email: string, password: string) => Promise<void>
  registerWithEmail: (input: RegisterInput) => Promise<void>
  sendPasswordReset: (email: string) => Promise<void>
  resendVerificationEmail: () => Promise<void>
  /** Adds an email/password login to the signed-in (Google) account. */
  createPassword: (password: string) => Promise<void>
  /** Re-checks verification; returns false if the email still isn't verified. */
  confirmEmailVerified: () => Promise<boolean>
  saveProfile: (details: ProfileDetails) => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

const NOT_CONFIGURED = "Sign-in isn't configured yet. Add the VITE_FIREBASE_* values to frontend/.env."

function requireAuth(): Auth {
  if (!firebaseAuth) throw new Error(NOT_CONFIGURED)
  return firebaseAuth
}

function needsEmailVerification(user: FirebaseUser) {
  return !user.emailVerified && hasPassword(user)
}

function hasPassword(user: FirebaseUser) {
  return user.providerData.some((provider) => provider.providerId === "password")
}

/**
 * New accounts must have a password, including ones created with Google, so students can
 * also sign in with email and password. Existing accounts (profile already saved) aren't asked.
 */
function statusAfterSync(account: FirebaseUser, appUser: AppUser): AuthStatus {
  if (appUser.isProfileComplete) return "ready"
  return hasPassword(account) ? "needs-profile" : "needs-password"
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>(isFirebaseConfigured ? "loading" : "signed-out")
  const [user, setUser] = useState<AppUser | null>(null)
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null)
  const [allowedEmailDomains, setAllowedEmailDomains] = useState<string[]>([])
  const [collegesByDomain, setCollegesByDomain] = useState<Record<string, string>>({})
  const [authError, setAuthError] = useState("")

  const syncAttempt = useRef(0)
  const syncSession = useCallback(async (account: FirebaseUser) => {
    if (firebaseAuth?.currentUser !== account) return
    const attempt = ++syncAttempt.current
    const isCurrent = () => syncAttempt.current === attempt && firebaseAuth?.currentUser === account
    setAuthError("")
    setStatus("loading")
    try {
      const { user: appUser } = await apiRequest<{ user: AppUser }>("/auth/session", {
        method: "POST",
        body: { name: account.displayName ?? undefined },
      })
      if (!isCurrent()) return
      setUser(appUser)
      setStatus(statusAfterSync(account, appUser))
    } catch (error) {
      if (!isCurrent()) return
      setUser(null)
      setAuthError(error instanceof ApiError ? error.message : "We couldn't finish signing you in. Please try again.")
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        try {
          await firebaseSignOut(firebaseAuth)
        } catch {
          if (isCurrent()) setStatus("sync-error")
        }
        return
      }
      setStatus("sync-error")
    }
  }, [])

  const retrySession = useCallback(() => {
    const account = firebaseAuth?.currentUser
    if (account) void syncSession(account)
  }, [syncSession])

  useEffect(() => {
    if (!firebaseAuth) return
    const unsubscribe = onAuthStateChanged(firebaseAuth, (account) => {
      syncAttempt.current += 1
      setFirebaseUser(account)
      setUser(null)
      if (!account) {
        setStatus("signed-out")
        return
      }
      if (needsEmailVerification(account)) {
        setStatus("unverified")
        return
      }
      void syncSession(account)
    })
    return () => {
      syncAttempt.current += 1
      unsubscribe()
    }
  }, [syncSession])

  useEffect(() => {
    apiRequest<{ allowedEmailDomains: string[]; collegesByDomain?: Record<string, string> }>("/auth/config", { auth: false })
      .then((config) => {
        setAllowedEmailDomains(config.allowedEmailDomains)
        setCollegesByDomain(config.collegesByDomain ?? {})
      })
      .catch(() => undefined)
  }, [])

  const clearAuthError = useCallback(() => setAuthError(""), [])

  const signInWithGoogle = useCallback(async () => {
    const provider = new GoogleAuthProvider()
    provider.setCustomParameters({ prompt: "select_account" })
    try {
      await signInWithPopup(requireAuth(), provider)
    } catch (error) {
      throw new Error(describeAuthError(error, "Google sign-in didn't complete. Please try again."))
    }
  }, [])

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    try {
      await signInWithEmailAndPassword(requireAuth(), email.trim(), password)
    } catch (error) {
      throw new Error(describeAuthError(error))
    }
  }, [])

  const registerWithEmail = useCallback(
    async ({ name, email, password }: RegisterInput) => {
      if (!isEmailAllowed(email, allowedEmailDomains)) {
        throw new Error(`Use your college email address (${formatDomainList(allowedEmailDomains)}).`)
      }
      try {
        const credential = await createUserWithEmailAndPassword(requireAuth(), email.trim(), password)
        await updateProfile(credential.user, { displayName: name.trim() })
        await sendEmailVerification(credential.user)
      } catch (error) {
        throw new Error(describeAuthError(error))
      }
    },
    [allowedEmailDomains],
  )

  const sendPasswordReset = useCallback(async (email: string) => {
    try {
      await sendPasswordResetEmail(requireAuth(), email.trim())
    } catch (error) {
      // Don't reveal whether an account exists for this email.
      if (error instanceof Error && "code" in error && error.code === "auth/user-not-found") return
      throw new Error(describeAuthError(error))
    }
  }, [])

  const resendVerificationEmail = useCallback(async () => {
    const current = requireAuth().currentUser
    if (!current) throw new Error("Sign in again to resend the verification email.")
    try {
      await sendEmailVerification(current)
    } catch (error) {
      throw new Error(describeAuthError(error))
    }
  }, [])

  const createPassword = useCallback(async (password: string) => {
    const current = requireAuth().currentUser
    if (!current?.email) throw new Error("Sign in again to create your password.")
    try {
      await linkWithCredential(current, EmailAuthProvider.credential(current.email, password))
    } catch (error) {
      // Already has a password (e.g. set in another tab): nothing left to do.
      const code = error instanceof Error && "code" in error ? error.code : ""
      if (code !== "auth/provider-already-linked") throw new Error(describeAuthError(error))
    }
    await reload(current)
    setStatus("needs-profile")
  }, [])

  const confirmEmailVerified = useCallback(async () => {
    const current = requireAuth().currentUser
    if (!current) return false
    await reload(current)
    if (!current.emailVerified) return false
    await current.getIdToken(true) // refresh so the token carries email_verified = true
    await syncSession(current)
    return true
  }, [syncSession])

  const saveProfile = useCallback(async (details: ProfileDetails) => {
    const { user: appUser } = await apiRequest<{ user: AppUser }>("/users/me", {
      method: "PUT",
      body: { ...details, phone: details.phone.trim() },
    })
    setUser(appUser)
    setStatus("ready")
  }, [])

  const signOut = useCallback(async () => {
    setAuthError("")
    if (firebaseAuth) await firebaseSignOut(firebaseAuth)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      firebaseUser,
      isConfigured: isFirebaseConfigured,
      allowedEmailDomains,
      collegesByDomain,
      authError: authError || (isFirebaseConfigured ? "" : NOT_CONFIGURED),
      retrySession,
      clearAuthError,
      signInWithGoogle,
      signInWithEmail,
      registerWithEmail,
      sendPasswordReset,
      resendVerificationEmail,
      createPassword,
      confirmEmailVerified,
      saveProfile,
      signOut,
    }),
    [status, user, firebaseUser, allowedEmailDomains, collegesByDomain, authError, retrySession, clearAuthError, signInWithGoogle, signInWithEmail, registerWithEmail, sendPasswordReset, resendVerificationEmail, createPassword, confirmEmailVerified, saveProfile, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error("useAuth must be used inside <AuthProvider>.")
  return context
}
