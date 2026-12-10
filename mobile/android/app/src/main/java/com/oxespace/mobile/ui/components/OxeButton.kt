package com.oxespace.mobile.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeMotion
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType

/*
 * 1.5.0 F10 CR-A42. Test: ComponentsSnapshotTest.
 * Design: #627 HANDOFF-MOBILE.md & calm pill redesign: 48 dp min touch target, OxeRadius.full pill shape.
 * Primary (accent), secondary (borderless tonal surface), ghost (tonal fill + accent text), danger (soft danger with subtle border).
 * Deny is never danger red (§6).
 * Wave 4 motion gate: subtle tactile scale(0.975) on active press with OxeMotion.easeOut, instant when reduced motion is on.
 */

enum class OxeButtonKind { PRIMARY, SECONDARY, GHOST, DANGER }

private class OxeButtonColors(val container: Color, val content: Color, val border: Color?)

@Composable
private fun oxeButtonColors(kind: OxeButtonKind): OxeButtonColors {
    val c = Oxe.colors
    return when (kind) {
        OxeButtonKind.PRIMARY -> OxeButtonColors(c.accent, c.textOnAccent, null)
        OxeButtonKind.SECONDARY -> OxeButtonColors(c.fillHover, c.textPrimary, null)
        OxeButtonKind.GHOST -> OxeButtonColors(c.fillHover, c.textAccent, null)
        OxeButtonKind.DANGER -> OxeButtonColors(c.intentDangerBg, c.intentDangerFg, c.intentDangerBorder.copy(alpha = 0.55f))
    }
}

@Composable
fun OxeButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: OxeButtonKind = OxeButtonKind.PRIMARY,
    enabled: Boolean = true,
    /** CR-A42b-2: a label in another family, e.g. the terminal keys in Plex Mono (DESIGN #744). */
    fontFamily: androidx.compose.ui.text.font.FontFamily? = null,
    maxLines: Int = 2,
) {
    val colors = oxeButtonColors(kind)
    val c = Oxe.colors
    val motion = Oxe.motion
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled && motion.durationFast > 0) 0.975f else 1f,
        animationSpec = tween(durationMillis = motion.durationFast, easing = OxeMotion.easeOut),
        label = "oxeButtonPressScale",
    )
    Button(
        onClick = onClick,
        modifier = modifier
            .heightIn(min = 48.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            },
        enabled = enabled,
        interactionSource = interaction,
        shape = RoundedCornerShape(OxeRadius.full),
        colors = ButtonDefaults.buttonColors(
            containerColor = colors.container,
            contentColor = colors.content,
            disabledContainerColor = c.surfaceSunken,
            disabledContentColor = c.textDisabled,
        ),
        elevation = ButtonDefaults.buttonElevation(
            defaultElevation = 0.dp,
            pressedElevation = 0.dp,
            focusedElevation = 0.dp,
            hoveredElevation = 0.dp,
            disabledElevation = 0.dp,
        ),
        border = colors.border?.let { BorderStroke(1.dp, if (enabled) it else c.borderSubtle.copy(alpha = 0.4f)) },
        contentPadding = PaddingValues(horizontal = OxeSpace.space4, vertical = OxeSpace.space2),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = OxeType.weightSemibold, fontFamily = fontFamily ?: MaterialTheme.typography.labelLarge.fontFamily),
            textAlign = TextAlign.Center,
            maxLines = maxLines,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
