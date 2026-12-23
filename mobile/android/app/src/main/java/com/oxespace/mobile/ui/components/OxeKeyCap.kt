package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeFonts
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

/** A high-contrast keycap (`OxeRadius.md`) centered inside a 48 dp minimum touch target. */
@Composable
fun OxeKeyCap(
    label: String,
    onClick: () -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    active: Boolean = false,
    subtleAccent: Boolean = false,
    fontFamily: FontFamily? = OxeFonts.mono,
) {
    val haptic = LocalHapticFeedback.current
    val shape = RoundedCornerShape(OxeRadius.md)
    val c = Oxe.colors
    val bg = if (active) c.surfaceInverse else c.surfaceRaised
    val stroke = if (active) c.surfaceInverse else c.borderControl
    val fg = when {
        active -> c.surfaceCanvas
        subtleAccent -> c.textAccent
        else -> c.textPrimary
    }
    Box(
        modifier
            .widthIn(min = 48.dp)
            .heightIn(min = 48.dp)
            .semantics(mergeDescendants = true) {}
            .clickable(enabled = enabled, role = Role.Button, onClick = {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            })
            .alpha(if (enabled) 1f else 0.45f),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .widthIn(min = 48.dp)
                .heightIn(min = 40.dp)
                .clip(shape)
                .background(bg, shape)
                .border(1.dp, stroke, shape)
                .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space1),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge.copy(
                    fontFamily = fontFamily ?: MaterialTheme.typography.labelLarge.fontFamily,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                ),
                color = fg,
                maxLines = 1,
            )
        }
    }
}
