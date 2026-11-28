import { createContext, type ReactNode } from 'react'

/**
 * CONCEPT ONLY (concept/insights-journal-risks): the card a lit row opens, handed in by the concept's story when the
 * real card cannot draw its line (a new kind of news, in its own words). Absent everywhere in the app. Never merged.
 */
export const ConceptRowCard = createContext<((ref: string) => ReactNode | undefined) | null>(null)
