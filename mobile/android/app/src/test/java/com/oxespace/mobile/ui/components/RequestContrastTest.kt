package com.oxespace.mobile.ui.components

import androidx.compose.ui.graphics.Color
import com.oxespace.mobile.ui.f4.contrast
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.oxeColorsFor
import org.junit.Assert.assertTrue
import org.junit.Test

class RequestContrastTest {
    @Test
    fun denialAndQuestionChoicesMeetContrastTargetsInEveryPalette() {
        for (scheme in OxeColorSchemeId.entries) for (night in listOf(false, true)) {
            val c = oxeColorsFor(scheme, dark = night)
            fun checkRatio(label: String, foreground: Color, background: Color, minimum: Float) {
                val ratio = contrast(foreground, background)
                assertTrue("$scheme dark=$night $label measured $ratio, requires $minimum", ratio >= minimum)
            }
            // Denial leads on critical requests and takes the secondary style on the queue.
            for (kind in listOf(OxeButtonKind.PRIMARY, OxeButtonKind.SECONDARY)) {
                val button = oxeButtonColors(kind, c)
                checkRatio("deny $kind", button.content, button.container, 4.5f)
                checkRatio("deny $kind boundary", button.border ?: button.container, c.surfaceRaised, 3f)
            }
            for (picked in listOf(false, true)) {
                val background = if (picked) c.accentSoft else c.surfaceRaised
                val edge = c.choiceBorder(picked)
                checkRatio("choice $picked inside", edge, background, 3f)
                checkRatio("choice $picked outside", edge, c.surfaceCanvas, 3f)
                checkRatio("choice $picked label", c.textPrimary, background, 4.5f)
                checkRatio("choice $picked description", c.textSecondary, background, 4.5f)
            }
            checkRatio("critical warning", c.intentDangerFg, c.intentDangerBg, 4.5f)
            checkRatio("queue header", c.attnFg, c.attnBg, 4.5f)
        }
    }
}
