import {
  useState,
  useRef,
  useEffect,
  useId,
  useCallback,
  type KeyboardEvent,
} from "react"
import { motion, useReducedMotion } from "motion/react"
import { cn } from "@/lib/utils"

function GooeyFilter({
  filterId,
  blur,
}: {
  filterId: string
  blur: number
}) {
  return (
    <svg className="pointer-events-none absolute h-0 w-0" aria-hidden>
      <defs>
        <filter id={filterId} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur in="SourceGraphic" stdDeviation={blur} result="blur" />
          <feColorMatrix
            in="blur"
            type="matrix"
            values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -10"
            result="goo"
          />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
      </defs>
    </svg>
  )
}

function SearchIcon({ layoutId }: { layoutId?: string }) {
  return (
    <motion.svg
      aria-hidden="true"
      layoutId={layoutId}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      className="size-4 shrink-0"
    >
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </motion.svg>
  )
}

const transition = {
  duration: 0.4,
  type: "spring" as const,
  bounce: 0.25,
}

const iconBubbleVariants = {
  collapsed: { scale: 0, opacity: 0 },
  expanded: { scale: 1, opacity: 1 },
}

export interface GooeyInputClassNames {
  root?: string
  filterWrap?: string
  buttonRow?: string
  trigger?: string
  input?: string
  bubble?: string
  bubbleSurface?: string
}

export interface GooeyInputProps {
  placeholder?: string
  label?: string
  className?: string
  classNames?: GooeyInputClassNames
  /** Collapsed control width in px */
  collapsedWidth?: number
  /** Expanded control width in px */
  expandedWidth?: number
  /** Horizontal offset when expanded (px), aligns detached bubble */
  expandedOffset?: number
  /** Gaussian blur amount for the gooey SVG filter */
  gooeyBlur?: number
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
}

export function GooeyInput({
  placeholder = "Type to search...",
  label = "Search",
  className,
  classNames,
  collapsedWidth = 115,
  expandedWidth = 200,
  expandedOffset = 50,
  gooeyBlur = 5,
  value: valueProp,
  defaultValue = "",
  onValueChange,
  onOpenChange,
  disabled = false,
}: GooeyInputProps) {
  const reactId = useId()
  const safeId = reactId.replace(/[^a-zA-Z0-9_-]/g, "")
  const filterId = `gooey-filter-${safeId}`
  const reducedMotion = useReducedMotion()
  const iconLayoutId = reducedMotion ? undefined : `gooey-input-icon-${safeId}`

  const inputRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const focusTarget = useRef<"input" | "trigger" | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue)

  const searchText = valueProp ?? uncontrolledValue
  const isExpanded = isOpen || Boolean(searchText)
  const animation = reducedMotion ? { duration: 0 } : transition

  const setSearchText = useCallback(
    (next: string) => {
      if (valueProp === undefined) setUncontrolledValue(next)
      onValueChange?.(next)
    },
    [valueProp, onValueChange],
  )

  useEffect(() => {
    if (focusTarget.current === "input" && isExpanded) {
      inputRef.current?.focus()
    } else if (focusTarget.current === "trigger" && !isExpanded) {
      triggerRef.current?.focus()
    } else {
      return
    }
    focusTarget.current = null
  }, [isExpanded])

  const handleExpand = () => {
    focusTarget.current = "input"
    setIsOpen(true)
    onOpenChange?.(true)
  }

  const handleBlur = () => {
    if (searchText || focusTarget.current === "trigger") return
    setIsOpen(false)
    onOpenChange?.(false)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return
    event.preventDefault()
    focusTarget.current = "trigger"
    setSearchText("")
    setIsOpen(false)
    onOpenChange?.(false)
  }

  const surfaceClass = "bg-neutral-900 text-white shadow-sm ring-1 ring-black/10 dark:bg-neutral-100 dark:text-neutral-900"

  return (
    <div role="search" aria-label={label} className={cn("relative flex min-w-0 justify-center", className, classNames?.root)}>
      <GooeyFilter filterId={filterId} blur={gooeyBlur} />

      <div
        className={cn("relative flex h-10 max-w-full items-center", classNames?.filterWrap)}
        style={{ filter: reducedMotion ? undefined : `url(#${filterId})` }}
      >
        <motion.div
          className={cn("flex h-10 min-w-0 items-center rounded-full focus-within:ring-2 focus-within:ring-current focus-within:ring-offset-2", surfaceClass, classNames?.buttonRow)}
          initial={false}
          animate={isExpanded ? { width: expandedWidth, marginLeft: expandedOffset } : { width: collapsedWidth, marginLeft: 0 }}
          transition={animation}
        >
          {isExpanded ? (
            <motion.input
              ref={inputRef}
              type="search"
              aria-label={label}
              enterKeyHint="search"
              autoComplete="off"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              onBlur={handleBlur}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              placeholder={placeholder}
              className={cn("gooey-input-field h-full min-w-0 flex-1 rounded-full border-0 bg-transparent px-4 py-0 text-sm text-inherit placeholder:text-current/70", classNames?.input)}
            />
          ) : (
            <button
              ref={triggerRef}
              type="button"
              disabled={disabled}
              aria-label={label}
              onClick={handleExpand}
              className={cn("flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-full px-4 text-sm font-medium disabled:opacity-50", classNames?.trigger)}
            >
              <SearchIcon layoutId={iconLayoutId} />
              {placeholder}
            </button>
          )}
        </motion.div>

        <motion.div
          aria-hidden="true"
          className={cn("pointer-events-none absolute top-1/2 left-0 flex size-10 -translate-y-1/2 items-center justify-center", classNames?.bubble)}
          variants={iconBubbleVariants}
          initial={false}
          animate={isExpanded ? "expanded" : "collapsed"}
          transition={animation}
        >
          <div className={cn("flex size-10 items-center justify-center rounded-full", surfaceClass, classNames?.bubbleSurface)}>
            {isExpanded && <SearchIcon layoutId={iconLayoutId} />}
          </div>
        </motion.div>
      </div>
    </div>
  )
}
