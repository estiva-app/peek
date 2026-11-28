/**
 * CONCEPT — the two small parts the highlight panel is laid out with (Katerina, 29 Nov: "no mono fonts", "Details,
 * Source and Used use the kit's section header", "be very careful with the design").
 */
import type { ReactNode } from 'react'
import { SectionHeader, cn } from '@estiva-app/ui'

/**
 * Quiet words — a byline, a place, "As marked", "Not used yet": the caption size in the muted text colour, the third of
 * the kit's text colours, in the body font. The kit's MetaText says the same in Peek's theme in mono, as a time; these
 * are words, not times.
 */
export function Quiet({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('text-caption text-text-muted', className)}>{children}</span>
}

/**
 * One section of the panel: the kit's SectionHeader, then what it holds 8px under it. The header brings its own 8px in;
 * the wrapper takes it back, so its title lines up with the panel's words.
 */
export function PanelSection({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="-mx-2">
        <SectionHeader title={title} {...(count ? { count } : {})} hover="none" />
      </div>
      {children}
    </section>
  )
}
