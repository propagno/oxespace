package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.Alignment
import com.oxespace.mobile.ui.theme.OxeSpace
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe

enum class OxeIconButtonVariant { Default, Danger, Accent, Primary, Inverse }

/**
 * Standardized Obsidian Minimal icon button with a minimum 48 dp touch target, theme-aware colors from [Oxe.colors],
 * and a required TalkBack [contentDescription].
 */
@Composable
fun OxeIconButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: OxeIconButtonVariant = OxeIconButtonVariant.Default,
    enabled: Boolean = true,
    insetFill: Boolean = false,
    subtle: Boolean = false,
) {
    val c = Oxe.colors
    val contentColor = when (variant) {
        OxeIconButtonVariant.Default -> c.textPrimary
        OxeIconButtonVariant.Danger -> c.intentDangerFg
        OxeIconButtonVariant.Accent -> c.textAccent
        OxeIconButtonVariant.Primary -> c.textOnAccent
        OxeIconButtonVariant.Inverse -> c.surfaceCanvas
    }
    val filled = variant == OxeIconButtonVariant.Primary || variant == OxeIconButtonVariant.Inverse
    val background = when (variant) {
        OxeIconButtonVariant.Primary -> c.accent
        OxeIconButtonVariant.Inverse -> c.surfaceInverse
        else -> c.surfaceRaised.copy(alpha = 0f)
    }
    // Leave a gutter inside the touch target when the button sits inside an editor.
    val inset = insetFill && filled && enabled
    IconButton(
        onClick = onClick,
        modifier = modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
        enabled = enabled,
        colors = IconButtonDefaults.iconButtonColors(
            containerColor = if (inset) background.copy(alpha = 0f) else background,
            contentColor = contentColor,
            disabledContainerColor = if (filled) c.fillHover else background,
            disabledContentColor = if (filled) c.textSecondary else c.textDisabled,
        ),
    ) {
        Box(
            if (inset) Modifier.size(OxeSpace.space10).background(background, CircleShape) else Modifier,
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = icon,
                contentDescription = contentDescription,
                modifier = if (subtle) Modifier.size(OxeSpace.space5) else Modifier,
                tint = if (subtle && enabled && variant == OxeIconButtonVariant.Default) c.textSecondary else androidx.compose.material3.LocalContentColor.current,
            )
        }
    }
}
