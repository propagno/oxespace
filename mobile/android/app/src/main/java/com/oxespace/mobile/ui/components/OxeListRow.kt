package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

/** A single focus target with a leading glyph and a flexible label area. */
@Composable
fun OxeListRow(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable RowScope.() -> Unit,
) {
    val shape = RoundedCornerShape(OxeRadius.lg)
    Row(
        modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(shape)
            .background(Oxe.colors.surfaceRaised)
            .border(1.dp, Oxe.colors.borderDefault, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
        content = content,
    )
}
