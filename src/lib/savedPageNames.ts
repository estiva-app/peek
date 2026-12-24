import type { SavedScreenApp } from '@estiva-app/platform/saved-screen'

/** What Peek calls its sign-in keys, and which addresses open Desk: read by the app, and by the build that writes `index.html`. */
export const SAVED_PAGE: SavedScreenApp = {
  app: 'peek',
  token: 'peek.estivaId.token',
  clearedFor: 'peek.estivaId.cleared-for',
  same: { '/': '/app/desk', '/app': '/app/desk' },
}
