// @vitest-environment jsdom
// OXE-528 (option A): the reading size default went from 14 to 15 px. Before the store had a version it saved the size
// even when the person never chose it, so a saved 14 (the old default) becomes 15 once; any other saved size is kept.
import { afterEach, describe, expect, test } from 'vitest'
import { migrateThreadPrefs, THREAD_FONT_DEFAULT, THREAD_PREFS_VERSION, useThreadPrefs } from '../../src/store/thread-prefs.store'

const KEY = 'oxe.thread-appearance'

async function rehydrate(saved: object | null, version = 0): Promise<number> {
  // Reset first: persist writes the store back to storage on every setState, which would overwrite the saved value.
  useThreadPrefs.setState({ fontSize: THREAD_FONT_DEFAULT })
  if (saved) localStorage.setItem(KEY, JSON.stringify({ state: saved, version }))
  else localStorage.removeItem(KEY)
  await useThreadPrefs.persist.rehydrate()
  return useThreadPrefs.getState().fontSize
}

afterEach(() => localStorage.removeItem(KEY))

describe('OXE-528 · the saved reading size moves to the 15 px default once', () => {
  test('the default is 15 px and the store is at version 1', () => {
    expect(THREAD_FONT_DEFAULT).toBe(15)
    expect(THREAD_PREFS_VERSION).toBe(1)
  })

  test('migrateThreadPrefs: 14 becomes 15; 13 and 16 are kept; no value stays empty', () => {
    expect(migrateThreadPrefs({ fontSize: 14, sendKey: 'enter' }, 0)).toEqual({ fontSize: 15, sendKey: 'enter' })
    expect(migrateThreadPrefs({ fontSize: 13 }, 0)).toEqual({ fontSize: 13 })
    expect(migrateThreadPrefs({ fontSize: 16 }, 0)).toEqual({ fontSize: 16 })
    expect(migrateThreadPrefs({}, 0)).toEqual({})
    // Already migrated: a 14 saved at version 1 is the person's choice.
    expect(migrateThreadPrefs({ fontSize: 14 }, 1)).toEqual({ fontSize: 14 })
  })

  test('a saved 14 from before the version rehydrates as 15', async () => {
    expect(await rehydrate({ fontSize: 14 })).toBe(15)
  })

  test('13 and 16 saved before the version are kept', async () => {
    expect(await rehydrate({ fontSize: 13 })).toBe(13)
    expect(await rehydrate({ fontSize: 16 })).toBe(16)
  })

  test('no saved size reads the 15 px default', async () => {
    expect(await rehydrate({ sendKey: 'enter' })).toBe(15)
    expect(await rehydrate(null)).toBe(15)
  })

  test('a 14 chosen again after the migration stays 14', async () => {
    expect(await rehydrate({ fontSize: 14 }, THREAD_PREFS_VERSION)).toBe(14)
  })
})
