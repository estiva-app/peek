import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconChevronDown, IconLock, IconMessage } from '@tabler/icons-react'
import { IconButton, Menu, MenuItem } from '@estiva-app/ui'

/** The box's look while it writes a private note: the note's own wash and outline (Miky, 2 December). */
// The kit's box takes className on its wrapper, so the colour reaches its frame, two levels in, focused too.
export const NOTE_BOX = '[&>div>div]:!bg-accent-muted [&>div>div]:!border-accent-outline'

/**
 * Concept (Private, Shared, Secret), this branch only: a ▾ beside the box's Send that switches what Send sends, a message
 * (or comment) or a private note (Miky, 2 December: "the submit button a dropdown where you can switch it to private
 * note"), as well as `$` then Enter. The kit's box has no slot beside Send, so this puts it there, as the Insights,
 * Journal and Risks prototype puts its chip in the card's head row.
 */
export function SendAs({ note, onNote, message = 'Message', children }: { note: boolean; onNote: (note: boolean) => void; message?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const send = ref.current?.querySelector('button[aria-label="Send"]')
    if (!send?.parentElement) return
    const el = document.createElement('span')
    el.style.display = 'flex'
    send.parentElement.insertBefore(el, send.nextSibling)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- concept only: the place exists only once the box has drawn.
    setHost(el)
    return () => el.remove()
  }, [note])
  const choice = (label: string, icon: ReactNode, on: boolean) => (
    <MenuItem label={label} leading={icon} selected={on} onClick={() => onNote(label !== message)} />
  )
  const menu = (
    <Menu
      align="right"
      trigger={
        <IconButton aria-label="Send as" tooltip={note ? 'Sends a private note' : `Sends a ${message.toLowerCase()}`}>
          <IconChevronDown size={16} stroke={1.5} />
        </IconButton>
      }
    >
      {choice(message, <IconMessage size={16} stroke={1.5} />, !note)}
      {choice('Private note', <IconLock size={16} stroke={1.5} />, note)}
    </Menu>
  )
  // @estiva-escape(no-rebuilt-behaviour): concept only: the kit's box has no slot beside Send yet
  const placed = host ? createPortal(menu, host) : null
  return (
    <div ref={ref}>
      {children}
      {placed}
    </div>
  )
}
