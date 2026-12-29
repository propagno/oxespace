package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.OxeSpace

/** A multiline editor with one focus border around its text and actions. */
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
    val shape = MobileLayout.composer
    val interactions = remember { MutableInteractionSource() }
    val focused by interactions.collectIsFocusedAsState()
    Row(
        Modifier.fillMaxWidth().background(c.surfaceSunken, shape)
            .border(1.dp, if (focused) c.borderFocus else c.borderControl, shape)
            .padding(OxeSpace.space1),
        verticalAlignment = Alignment.Bottom,
    ) {
        leading()
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            interactionSource = interactions,
            enabled = enabled,
            maxLines = maxLines,
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = c.textPrimary),
            cursorBrush = SolidColor(c.accent),
            modifier = Modifier.weight(1f).padding(horizontal = OxeSpace.space1).heightIn(min = MobileLayout.target).semantics { contentDescription = label },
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
