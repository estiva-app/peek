/** Peek's signed-out page: Estiva ID sends the tab here at a sign-out, and it goes straight back (`forgetOnDevice.ts`). */
import { runSignedOutPage } from '@estiva-app/identity'
import { ESTIVA_ID_ORIGIN } from './sessionKey'
import { forgetOnDevice } from './forgetOnDevice'

const base = ESTIVA_ID_ORIGIN
if (base) void runSignedOutPage({ base, referrer: document.referrer, clear: forgetOnDevice, navigate: (url) => window.location.replace(url) })
