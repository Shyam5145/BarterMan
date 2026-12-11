import type { ComponentType, CSSProperties } from "react"

declare const PatternWaves: ComponentType<{
  preset?: "silk" | "ocean" | "pond" | "lines" | "terminal" | "mesh"
  pattern?: "dot" | "square" | "plus" | "line" | "glyph"
  wave?: "silk" | "swell" | "ripple"
  color?: string
  backgroundColor?: string
  fade?: "edges" | "center" | "bottom" | "top" | "none"
  fadeSize?: number
  spacing?: number
  markSize?: number
  depth?: number
  light?: number
  shine?: number
  contrast?: number
  scale?: number
  direction?: number
  characters?: string
  opacity?: number
  speed?: number
  interactive?: boolean
  cursorSize?: number
  cursorStrength?: number
  intro?: boolean
  paused?: boolean
  className?: string
  style?: CSSProperties
}>
export default PatternWaves
