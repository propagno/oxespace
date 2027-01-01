package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.OxeSpace

/** Wrapping the placeholder, text scaling and multiline drafts all need straight sides. */
private object EditorShape : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val single = with(density) { (MobileLayout.target + MobileLayout.inset).roundToPx() }
        val corners = if (size.height <= single) MobileLayout.composer else MobileLayout.expandedComposer
        return corners.createOutline(size, layoutDirection, density)
    }
}

/** The shortcut stays under the thumb as the draft grows upward. */
@Composable
fun OxeComposerField(
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean,
    label: String,
    hint: String,
    maxLines: Int,
    inlineStop: Boolean,
    leading: @Composable () -> Unit,
    actions: @Composable () -> Unit,
) {
    val c = Oxe.colors
    val shape = EditorShape
    val interactions = remember { MutableInteractionSource() }
    val focused by interactions.collectIsFocusedAsState()
    // Keep a single text node across layout changes so IME composition, selection and
    // accessibility focus survive a new draft. Preserve vertical room in landscape.
    val stacked = maxLines > 2 && value.isNotEmpty()
    val endInset = when {
        stacked -> OxeSpace.space3
        inlineStop -> MobileLayout.target * 2
        else -> MobileLayout.target
    }
    Box(
        Modifier.fillMaxWidth()
            .background(c.surfaceRaised, shape)
            .border(1.dp, if (focused) c.borderFocus else c.borderControl, shape)
            .padding(OxeSpace.space1),
    ) {
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            interactionSource = interactions,
            enabled = enabled,
            maxLines = maxLines,
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = c.textPrimary),
            cursorBrush = SolidColor(c.accent),
            modifier = Modifier.fillMaxWidth()
                .padding(
                    start = if (stacked) OxeSpace.space3 else MobileLayout.target,
                    end = endInset,
                    bottom = if (stacked) MobileLayout.target else OxeSpace.space0,
                )
                .heightIn(min = MobileLayout.target)
                .semantics { contentDescription = label },
            decorationBox = { field ->
                Box(Modifier.padding(vertical = MobileLayout.inset), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(
                        hint, modifier = Modifier.semantics { hideFromAccessibility() }, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary,
                        maxLines = maxLines, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                    )
                    field()
                }
            },
        )
        Box(Modifier.align(Alignment.BottomStart)) { leading() }
        Box(Modifier.align(Alignment.BottomEnd)) { actions() }
    }
}
