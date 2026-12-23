/** Where Peek's sign-in comes from and is kept: apart from the sign-in client, for the signed-out page, which starts none of it. */

/** The Estiva ID issuer this app signs in with. */
export const ESTIVA_ID_ORIGIN =
  (import.meta.env.VITE_ESTIVA_ID_ORIGIN as string | undefined) || 'https://id.estiva.app'

export const KEY_PREFIX = 'peek.estivaId'

/** Where the session is kept, in `localStorage`: another tab writing or removing it is a `storage` event on this key. */
export const SESSION_KEY = `${KEY_PREFIX}.token`
