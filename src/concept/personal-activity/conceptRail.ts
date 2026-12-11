import { createContext, type ReactNode } from 'react'

/**
 * Concept only (HIGH-9/HIGH-12 prototype, branch concept/personal-activity): an extra rail entry a story draws, to
 * show Activity as its own screen beside Desk. Nothing outside the prototype provides it.
 */
export const ConceptRailEntry = createContext<{ label: string; icon: ReactNode; active: boolean; onClick: () => void } | null>(null)
