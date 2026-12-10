import { useCallback, useEffect, useRef, useState } from "react"
import { useRealtime } from "../context/RealtimeContext"
import {
  changeAssistantThread, fetchAssistantThread, reviewAssistantDraft, type AssistantThreadState, type AssistantTypingEvent,
} from "../lib/assistant"
import type { Conversation } from "../types/chat"

export function AssistantTyping({ conversationId }: { conversationId: string }) {
  const { socket, connected } = useRealtime()
  const [job, setJob] = useState("")
  useEffect(() => {
    if (!socket || !connected) return
    let timer: number | undefined
    const update = (event: AssistantTypingEvent) => {
      if (event.conversationId !== conversationId) return
      if (!event.isTyping) {
        setJob((current) => current === event.jobId ? "" : current)
        return
      }
      window.clearTimeout(timer)
      setJob(event.jobId)
      timer = window.setTimeout(() => setJob(""), 20000)
    }
    socket.on("assistant:typing", update)
    return () => {
      window.clearTimeout(timer)
      socket.off("assistant:typing", update)
      setJob("")
    }
  }, [socket, connected, conversationId])
  return job && connected ? <p className="chat-assistant-typing" role="status">AI Seller Assistant is typing…</p> : null
}

export default function ChatAssistant({ conversation }: { conversation: Conversation }) {
  const { socket, connected } = useRealtime()
  const { id, role, lastMessageAt } = conversation
  const [state, setState] = useState<AssistantThreadState | null>(null)
  const [edit, setEdit] = useState<{ id: string; text: string; remember: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const request = useRef(0)

  const fetchState = useCallback(() => {
    const sequence = ++request.current
    return fetchAssistantThread(id).then((next) => {
      if (sequence === request.current) setState(next)
    }, (failure: Error) => {
      if (sequence === request.current) setError(failure.message)
    })
  }, [id])

  useEffect(() => {
    void fetchState()
    const onChange = ({ conversationId }: { conversationId: string }) => {
      if (conversationId === id) void fetchState()
    }
    socket?.on("assistant:changed", onChange)
    return () => {
      request.current += 1
      socket?.off("assistant:changed", onChange)
    }
  }, [id, lastMessageAt, fetchState, socket, connected])

  const run = async (action: () => Promise<AssistantThreadState>) => {
    setBusy(true)
    setError("")
    ++request.current
    try {
      await action()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The assistant could not complete that action.")
    } finally {
      await fetchState()
      setBusy(false)
    }
  }

  const draft = state?.draft
  const current = draft && edit?.id === draft.id ? edit : draft ? { id: draft.id, text: draft.text, remember: false } : null
  const consent = state?.consent ?? conversation.assistantConsent
  const paused = state?.paused ?? conversation.assistantPaused
  return (
    <div className="chat-assistant-controls">
      {error && <p className="assistant-error" role="alert">{error}</p>}
      {role === "buyer" ? (
        <details>
          <summary>{consent ? "AI replies allowed" : "AI reply preferences"}</summary>
          <p>Allow Google Gemini to process relevant messages you send from now on and seller replies in this chat when the seller uses the assistant or enables automatic learning. Google may use free-tier inputs to improve its products. You can turn this off anytime.</p>
          <button type="button" className="chat-text-button" disabled={busy || !state}
            onClick={() => void run(() => changeAssistantThread(id, { consent: !consent }))}>
            {consent ? "Turn off AI replies" : "Allow AI replies"}
          </button>
        </details>
      ) : (
        <>
          <div className="assistant-actions">
            <small>{paused ? "Assistant paused" : "AI Seller Assistant"}</small>
            <button type="button" className="chat-text-button" disabled={busy || !state}
              onClick={() => void run(() => changeAssistantThread(id, { paused: !paused }))}>
              {paused ? "Resume assistant" : "Pause and take over"}
            </button>
          </div>
          {!paused && !consent && <small>The buyer can allow AI replies from their chat preferences.</small>}
          {!paused && state?.generating && <small role="status">Preparing a reply…</small>}
          {!paused && state?.failed && <small role="status">The assistant is temporarily unavailable. You can reply below.</small>}
          {!paused && draft && current && (
            <form className="chat-assistant-draft" onSubmit={(event) => {
              event.preventDefault()
              void run(() => reviewAssistantDraft(id, draft.id, { action: "approve", text: current.text, remember: current.remember }))
            }}>
              <label>
                <span>Suggested reply</span>
                <textarea maxLength={2000} value={current.text} disabled={busy}
                  onChange={(event) => setEdit({ ...current, text: event.target.value })} />
              </label>
              {["details", "instructions"].includes(draft.topic) && (
                <label className="assistant-check"><input type="checkbox" checked={current.remember} disabled={busy}
                  onChange={(event) => setEdit({ ...current, remember: event.target.checked })} />
                  <span>Save as an approved answer</span></label>
              )}
              <div className="assistant-actions">
                <button type="submit" className="primary" disabled={busy || !current.text.trim()}>Approve and send</button>
                <button type="button" className="ghost-button" disabled={busy}
                  onClick={() => void run(() => reviewAssistantDraft(id, draft.id, { action: "reject" }))}>Reject</button>
              </div>
            </form>
          )}
        </>
      )}
      <AssistantTyping key={id} conversationId={id} />
    </div>
  )
}
