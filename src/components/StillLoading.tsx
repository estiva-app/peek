import type { ReactNode } from 'react'
import { useStillLoading } from '@/lib/stillLoading'

/** Around the loading shape of a page's main list: while it is drawn, the frame may say the page waits on the signer. */
export function StillLoading({ children }: { children: ReactNode }) {
  useStillLoading()
  return children
}
