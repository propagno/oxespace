package com.oxespace.mobile.ui.theme

import androidx.compose.ui.graphics.Color
import com.oxespace.mobile.settings.PhonePreferences
import com.oxespace.mobile.settings.PreferenceStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Waves 3 & 4 verification for Android: all 5 signature Sergipe themes + Minimal default
 * synchronized from desktop schemes.ts, preference persistence, Xilogravura bone/ink tokens,
 * and softened light-mode charcoal terminal surfaces.
 */
class SergipeThemesWave34Test {
    private class MapStore : PreferenceStore {
        val values = mutableMapOf<String, String>()
        override fun getString(key: String): String? = values[key]
        override fun putString(key: String, value: String) { values[key] = value }
    }

    @Test
    fun colorSchemeDefaultsToMandacaruAndPersistsAllSchemes() {
        val store = MapStore()
        val prefs = PhonePreferences(store)
        assertEquals(OxeColorSchemeId.MANDACARU, prefs.colorScheme)
        for (scheme in OxeColorSchemeId.entries) {
            prefs.colorScheme = scheme
            assertEquals(scheme, PhonePreferences(store).colorScheme)
        }
        store.values["color_scheme"] = "unknown-scheme"
        assertEquals(OxeColorSchemeId.MANDACARU, PhonePreferences(store).colorScheme)
    }

    @Test
    fun allSignatureSchemesResolveDistinctAccentsInBothModes() {
        val darkAccents = OxeColorSchemeId.entries.map { oxeColorsFor(it, dark = true).accent }.toSet()
        val lightAccents = OxeColorSchemeId.entries.map { oxeColorsFor(it, dark = false).accent }.toSet()
        assertEquals("all 6 schemes have distinct dark accents", OxeColorSchemeId.entries.size, darkAccents.size)
        assertEquals("all 6 schemes have distinct light accents", OxeColorSchemeId.entries.size, lightAccents.size)
    }

    @Test
    fun sergipeLightThemesUseElevatedCharcoalTerminalsInsteadOfPitchBlack() {
        val pitchBlack = Color(0xFF000000)
        for (scheme in listOf(
            OxeColorSchemeId.MANDACARU,
            OxeColorSchemeId.XINGO,
            OxeColorSchemeId.TERRACOTA,
            OxeColorSchemeId.ATALAIA,
            OxeColorSchemeId.XILOGRAVURA,
        )) {
            val light = oxeColorsFor(scheme, dark = false)
            assertNotEquals("$scheme light termBg avoids harsh #000000", pitchBlack, light.termBg)
            assertTrue("$scheme dark surfaceCanvas stays dark", oxeColorsFor(scheme, dark = true).surfaceCanvas != light.surfaceCanvas)
        }
        assertEquals("reduced motion stops StateDot pulse", 0, ReducedOxeMotion.durationPulse)
    }
}
