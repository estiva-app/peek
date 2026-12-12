/**
 * BUZ-3: the relay refuses a team name another team already has, private teams
 * included. A person reads that in the app's words, not the relay's.
 */
import { describe, expect, it } from 'vitest'
import { teamNameRefusal } from './foreign'

describe('a team name somebody already has', () => {
  it('says there is already a team called that', () => {
    expect(teamNameRefusal('invalid: an open channel named "Design" already exists')).toBe(
      'Another team is called Design. Try another name.',
    )
  })

  it('leaves any other refusal as the relay said it', () => {
    expect(teamNameRefusal('restricted: only the team owners may rename it')).toBe(
      'restricted: only the team owners may rename it',
    )
    expect(teamNameRefusal(undefined)).toBeUndefined()
  })
})
