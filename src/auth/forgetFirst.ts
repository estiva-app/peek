/** First of all `main.tsx` imports, so nothing has read what the last person left when it goes (LEAFO-12). */
import { forgetIfSignedOutSince } from './forgetKept'

forgetIfSignedOutSince()
