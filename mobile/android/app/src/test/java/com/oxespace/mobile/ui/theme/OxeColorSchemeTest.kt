package com.oxespace.mobile.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Material slots keep the desktop's AA contrast: every "on" color is readable on the slot it sits on. */
class OxeColorSchemeTest {
    private fun contrast(a: Color, b: Color): Double {
        val (light, dark) = listOf(a.luminance().toDouble(), b.luminance().toDouble()).sortedDescending()
        return (light + 0.05) / (dark + 0.05)
    }

    @Test
    fun everyTextSlotIsAaOnItsBackground() {
        for ((name, dark) in listOf("light" to false, "dark" to true)) {
            val colors = if (dark) DarkOxeColors else LightOxeColors
            val scheme = oxeColorScheme(colors, dark)
            val pairs = mapOf(
                "onPrimary/primary" to (scheme.onPrimary to scheme.primary),
                "onPrimaryContainer/primaryContainer" to (scheme.onPrimaryContainer to scheme.primaryContainer),
                "onBackground/background" to (scheme.onBackground to scheme.background),
                "onSurface/surface" to (scheme.onSurface to scheme.surface),
                "onSurface/surfaceContainerHighest" to (scheme.onSurface to scheme.surfaceContainerHighest),
                "onSurfaceVariant/surface" to (scheme.onSurfaceVariant to scheme.surface),
                "onSurfaceVariant/surfaceVariant" to (scheme.onSurfaceVariant to scheme.surfaceVariant),
                "onError/error" to (scheme.onError to scheme.error),
                "onErrorContainer/errorContainer" to (scheme.onErrorContainer to scheme.errorContainer),
                "onTertiaryContainer/tertiaryContainer" to (scheme.onTertiaryContainer to scheme.tertiaryContainer),
                "inverseOnSurface/inverseSurface" to (scheme.inverseOnSurface to scheme.inverseSurface)
            )
            for ((pair, colorsOf) in pairs) {
                val ratio = contrast(colorsOf.first, colorsOf.second)
                assertTrue("$name $pair is ${"%.2f".format(ratio)}:1", ratio >= 4.5)
            }
        }
    }

    @Test
    fun conversationSurfacesMeetContrastTargetsAcrossPalettes() {
        for (scheme in OxeColorSchemeId.entries) {
            for (dark in listOf(false, true)) {
                val c = oxeColorsFor(scheme, dark)
                fun checkPair(name: String, foreground: Color, background: Color, minimum: Double = 4.5) {
                    val ratio = contrast(foreground, background)
                    assertTrue("$scheme dark=$dark $name is $ratio:1", ratio >= minimum)
                }
                checkPair("queue", c.textPrimary, c.surfaceRaised)
                checkPair("file path", c.textPrimary, c.surfaceCanvas)
                checkPair("prompt", c.textPrimary, c.fillSelected)
                checkPair("reading prompt", c.textPrimary, c.accentSoft)
                checkPair("conversation metadata", c.textSecondary, c.surfaceCanvas)
                checkPair("execution disclosure", c.textAccent, c.surfaceCanvas)
                checkPair("draft", c.textPrimary, c.surfaceSunken)
                checkPair("draft hint", c.textSecondary, c.surfaceSunken)
                checkPair("send glyph", c.textOnAccent, c.accent, 3.0)
                checkPair("stop glyph", c.intentDangerFg, c.surfaceSunken, 3.0)
                checkPair("shortened prompt", c.textSecondary, c.fillSelected)
                checkPair("shortcut", c.textAccent, c.surfaceOverlay)
                checkPair("shortcut description", c.textSecondary, c.surfaceOverlay)
                checkPair("editor", c.borderControl, c.surfaceRaised, 3.0)
            }
        }
    }

    @Test
    fun terminalControlsMeetContrastTargetsAcrossPalettes() {
        for (scheme in OxeColorSchemeId.entries) {
            for (dark in listOf(false, true)) {
                val c = oxeColorsFor(scheme, dark)
                val mode = "$scheme dark=$dark"
                assertTrue("$mode permission", contrast(c.textPrimary, c.fillSelected) >= 4.5)
                assertTrue("$mode key label", contrast(c.textPrimary, c.surfaceRaised) >= 4.5)
                assertTrue("$mode Ctrl chord", contrast(c.textAccent, c.surfaceRaised) >= 4.5)
                assertTrue("$mode Ctrl active", contrast(c.surfaceCanvas, c.surfaceInverse) >= 4.5)
                assertTrue("$mode key and input outlines", contrast(c.borderControl, c.surfaceRaised) >= 3.0)
            }
        }
    }

    @Test
    fun activityControlsMeetContrastTargetsAcrossPalettes() {
        for (scheme in OxeColorSchemeId.entries) {
            for (dark in listOf(false, true)) {
                val c = oxeColorsFor(scheme, dark)
                val mode = "$scheme dark=$dark"
                assertTrue("$mode progress", contrast(c.textAccent, c.fillSelected) >= 3.0)
                assertTrue("$mode action", contrast(c.textAccent, c.surfaceRaised) >= 4.5)
                assertTrue("$mode filter border", contrast(c.borderControl, c.surfaceRaised) >= 3.0)
                for (surface in listOf(c.surfaceRaised, c.fillSelected)) {
                    assertTrue("$mode label", contrast(c.textPrimary, surface) >= 4.5)
                    assertTrue("$mode count", contrast(c.textSecondary, surface) >= 4.5)
                    assertTrue("$mode pending count", contrast(c.attnFg, surface) >= 4.5)
                }
            }
        }
    }

    @Test
    fun channelTextAndIconsMeetContrastTargets() {
        for (scheme in OxeColorSchemeId.entries) {
            for (dark in listOf(false, true)) {
                val c = oxeColorsFor(scheme, dark)
                val mode = "$scheme dark=$dark"
                for (surface in listOf(c.surfaceCanvas, c.surfaceRaised)) {
                    assertTrue("$mode heading", contrast(c.textPrimary, surface) >= 4.5)
                    assertTrue("$mode context", contrast(c.textSecondary, surface) >= 4.5)
                    assertTrue("$mode channel glyph", contrast(c.textAccent, surface) >= 3.0)
                }
                assertTrue("$mode author", contrast(c.textAccent, c.surfaceRaised) >= 4.5)
                assertTrue("$mode failure", contrast(c.intentDangerFg, c.surfaceRaised) >= 4.5)
                assertTrue("$mode read-only", contrast(c.textPrimary, c.fillSelected) >= 4.5)
            }
        }
    }

    @Test
    fun pairingLabelsAndVerificationTilesHaveContrastAcrossPalettes() {
        for (scheme in OxeColorSchemeId.entries) {
            for (dark in listOf(false, true)) {
                val c = oxeColorsFor(scheme, dark)
                val mode = "$scheme dark=$dark"
                assertTrue("$mode code", contrast(c.textPrimary, c.fillSelected) >= 4.5)
                assertTrue("$mode border", contrast(c.borderControl, c.surfaceRaised) >= 3.0)
                assertTrue("$mode steps", contrast(c.textSecondary, c.surfaceRaised) >= 4.5)
                assertTrue("$mode current", contrast(c.textPrimary, c.surfaceRaised) >= 4.5)
                assertTrue("$mode error", contrast(c.intentDangerFg, c.intentDangerBg) >= 4.5)
                assertTrue("$mode done", contrast(c.textOnAccent, c.accent) >= 3.0)
                assertTrue("$mode connection", contrast(c.textSecondary, c.surfaceCanvas) >= 4.5)
            }
        }
    }

    @Test
    fun settingsChoicesAndPreviewsMeetContrastTargets() {
        for (scheme in OxeColorSchemeId.entries) {
            for (dark in listOf(false, true)) {
                val c = oxeColorsFor(scheme, dark)
                val mode = "$scheme dark=$dark"
                for (surface in listOf(c.surfaceRaised, c.fillSelected)) {
                    assertTrue("$mode label", contrast(c.textPrimary, surface) >= 4.5)
                    assertTrue("$mode check", contrast(c.textAccent, surface) >= 3.0)
                }
                assertTrue("$mode control", contrast(c.borderControl, c.surfaceRaised) >= 3.0)
                assertTrue("$mode off", contrast(c.textSecondary, c.surfaceSunken) >= 4.5)
                assertTrue("$mode on", contrast(c.textOnAccent, c.accent) >= 3.0)
                assertTrue("$mode preview", contrast(c.termFg, c.termBg) >= 4.5)
            }
        }
    }

    @Test
    fun followsTheDesktopAccentPerMode() {
        assertEquals(LightOxeColors.accent, oxeColorScheme(LightOxeColors, dark = false).primary)
        assertEquals(DarkOxeColors.accent, oxeColorScheme(DarkOxeColors, dark = true).primary)
        assertEquals(LightOxeColors.surfaceCanvas, oxeColorScheme(LightOxeColors, dark = false).background)
    }

    @Test
    fun reducedMotionMakesTransitionsInstant() {
        assertEquals(0, ReducedOxeMotion.durationFast)
        assertEquals(0, ReducedOxeMotion.durationBase)
        assertEquals(0, ReducedOxeMotion.durationSlow)
        assertTrue(ReducedOxeMotion.durationSpin > StandardOxeMotion.durationSpin)
        assertEquals(200, StandardOxeMotion.durationBase)
    }
}
