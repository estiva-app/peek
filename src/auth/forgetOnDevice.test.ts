// @vitest-environment jsdom
/** A sign-out anywhere leaves nothing of the person's in Peek (LEAFO-12), on the browser's own storage. */
import { createDraftStore, draftKeys } from '@estiva-app/conversation'
import { beforeEach, expect, it, onTestFinished } from 'vitest'
import { forgetIfSignedOutSince } from './forgetKept'
import { forgetOnDevice } from './forgetOnDevice'
import { forgetTyped } from './forgetTyped'

const place = draftKeys.container('topic-1')
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('peek.estivaId.token', JSON.stringify({ accessToken: 'x' }))
  localStorage.setItem('peek-device-copy-owner', 'wss://relay|qa1')
  createDraftStore(localStorage).write(place, 'half-written')
  localStorage.setItem('peek.sidebarFolded', '1')
  localStorage.setItem('peek.kept-by-a-later-version', 'what they read')
})

it('the signed-out page leaves no sign-in, no unsent words and no copy that could be read as theirs, and keeps the settings', async () => {
  sessionStorage.setItem('what this tab had open', 'theirs')
  await forgetOnDevice()
  expect(sessionStorage.length).toBe(0)
  expect(localStorage.getItem('peek.estivaId.token')).toBeNull()
  expect(createDraftStore(localStorage).read(place)).toBeUndefined()
  expect(localStorage.getItem('peek.kept-by-a-later-version')).toBeNull()
  expect(localStorage.getItem('peek-device-copy-owner')).toBe('signed-out')
  expect(localStorage.getItem('peek.sidebarFolded')).toBe('1')
})

it('Peek’s own Sign out leaves no unsent words', () => {
  forgetTyped()
  expect(createDraftStore(localStorage).read(place)).toBeUndefined()
})

it('opened after a sign-out that did not reach it, Peek clears before it reads anything, once', async () => {
  onTestFinished(() => void (document.cookie = 'estiva_signed_out=; Max-Age=0; Path=/'))
  document.cookie = 'estiva_signed_out=1700.unheard; Path=/'
  forgetIfSignedOutSince()
  expect(localStorage.getItem('peek.estivaId.token')).toBeNull()
  expect(createDraftStore(localStorage).read(place)).toBeUndefined()
  expect(localStorage.getItem('peek-device-copy-owner')).toBe('signed-out')

  // Somebody signs in, and Estiva ID has heard of that sign-out by now.
  localStorage.setItem('peek.estivaId.token', JSON.stringify({ accessToken: 'y' }))
  document.cookie = 'estiva_signed_out=1700; Path=/'
  forgetIfSignedOutSince()
  expect(localStorage.getItem('peek.estivaId.token')).not.toBeNull()
})
