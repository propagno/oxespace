package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

/** A non-interactive state. In compact mode the icon carries the same spoken label. */
@Composable
fun OxeStatusPill(
    label: String,
    icon: ImageVector,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    val c = Oxe.colors
    Row(
        modifier.semantics(mergeDescendants = true) {}
            .background(c.fillSelected, RoundedCornerShape(OxeRadius.lg))
            .padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space0_5),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
    ) {
        Icon(icon, contentDescription = if (compact) label else null, tint = c.textPrimary, modifier = Modifier.size(16.dp))
        if (!compact) Text(label, style = MaterialTheme.typography.labelSmall, color = c.textPrimary)
    }
}
