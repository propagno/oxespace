package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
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
    leading: @Composable () -> Unit,
    actions: @Composable () -> Unit,
) {
    val c = Oxe.colors
    val shape = EditorShape
    val interactions = remember { MutableInteractionSource() }
    val focused by interactions.collectIsFocusedAsState()
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(MobileLayout.inset),
        verticalAlignment = Alignment.Bottom,
    ) {
        Box(Modifier.padding(bottom = OxeSpace.space1)) { leading() }
        Row(
            Modifier.weight(1f).background(c.fillHover, shape)
                .then(if (focused) Modifier.border(1.dp, c.borderFocus, shape) else Modifier)
                .padding(start = OxeSpace.space4, end = OxeSpace.space1, top = OxeSpace.space1, bottom = OxeSpace.space1),
            verticalAlignment = Alignment.Bottom,
        ) {
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                interactionSource = interactions,
                enabled = enabled,
                maxLines = maxLines,
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = c.textPrimary),
                cursorBrush = SolidColor(c.accent),
                modifier = Modifier.weight(1f).padding(end = OxeSpace.space1).heightIn(min = MobileLayout.target).semantics { contentDescription = label },
                decorationBox = { field ->
                    Box(Modifier.padding(vertical = MobileLayout.inset), contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(
                            hint, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary,
                            maxLines = maxLines, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                        )
                        field()
                    }
                },
            )
            actions()
        }
    }
}
