import { forgetAllDrafts } from '@estiva-app/conversation'

/**
 * Peek's own Sign out: the words typed here and never sent or saved go, whoever typed them (LEAFO-12). A sign-out
 * anywhere else reaches Peek through its signed-out page (`forgetOnDevice.ts`). Never throws.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/signing-out-clears-what-every-app-keeps-on-that-computer-what-you-read-and-what-you-typed.md
 */
export function forgetTyped(): void {
  try {
    forgetAllDrafts(localStorage)
  } catch {
    // Blocked storage: no draft was kept either.
  }
}
