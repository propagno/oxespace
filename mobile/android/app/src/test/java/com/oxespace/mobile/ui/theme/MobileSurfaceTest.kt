package com.oxespace.mobile.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileSurfaceTest {
    @Test
    fun shapesDoNotShrinkTargetsOrRoundTheDockedEdge() {
        assertTrue(MobileLayout.target.value >= 48f)
        assertTrue(MobileLayout.keyCap != MobileLayout.control)
        assertTrue(OxeRadius.lg < OxeRadius.control)
        assertTrue(OxeRadius.control < OxeRadius.group)
        assertTrue(OxeRadius.group < OxeRadius.composer)
        assertTrue(OxeRadius.composer < OxeRadius.sheet)
        assertEquals(MobileLayout.sheet.topStart, MobileLayout.sheet.topEnd)
        assertTrue(MobileLayout.sheet.bottomEnd != MobileLayout.sheet.topEnd)
        assertTrue(MobileLayout.prompt.topEnd != MobileLayout.prompt.bottomEnd)
    }

    @Test
    fun aFilteredSectionKeepsBothEndsRoundedEvenWithOnlyOneResult() {
        val single = MobileLayout.sectionRow(0, 0)
        val first = MobileLayout.sectionRow(0, 2)
        val inner = MobileLayout.sectionRow(1, 2)
        val last = MobileLayout.sectionRow(2, 2)
        assertEquals(MobileLayout.group, single)
        assertEquals(single.topStart, first.topStart)
        assertEquals(single.bottomEnd, last.bottomEnd)
        assertEquals(inner.bottomEnd, first.bottomEnd)
        assertEquals(inner.topStart, last.topStart)
        assertTrue(inner.topStart != single.topStart)
    }

    @Test
    fun labelsAgesAndActionsRemainReadableOnTonalSurfaces() {
        for (scheme in OxeColorSchemeId.entries) for (dark in listOf(false, true)) {
            val c = oxeColorsFor(scheme, dark)
            fun verify(foreground: Color, background: Color) {
                val a = foreground.luminance()
                val b = background.luminance()
                val ratio = (maxOf(a, b) + 0.05f) / (minOf(a, b) + 0.05f)
                assertTrue("$scheme dark=$dark $foreground on $background at $ratio", ratio >= 4.5f)
            }
            for (background in listOf(c.accentSoft, c.surfaceRaised)) {
                verify(c.textPrimary, background)
                verify(c.textSecondary, background)
                verify(c.textMuted, background)
                verify(c.textAccent, background)
            }
            verify(c.textOnAccent, c.accent)
            verify(c.intentWarningFg, c.intentWarningBg)
            verify(c.intentDangerFg, c.intentDangerBg)
            verify(c.textPrimary, c.intentDangerBg)
            verify(c.textSecondary, c.intentDangerBg)
        }
    }
}
