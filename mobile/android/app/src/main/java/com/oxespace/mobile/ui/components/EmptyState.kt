package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType

/*
 * 1.5.0 F10 CR-A42. Test: ComponentsSnapshotTest.
 * Design: #627 HANDOFF-MOBILE.md: an airy centered medallion, a title, concise text, and an optional pill action.
 * Empty lists, "No longer waiting".
 */
@Composable
fun EmptyState(
    title: String,
    text: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    action: NoticeAction? = null,
) {
    val c = Oxe.colors
    Column(
        modifier = modifier.fillMaxWidth().padding(horizontal = OxeSpace.space6, vertical = OxeSpace.space8),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
    ) {
        Box(
            modifier = Modifier
                .size(60.dp)
                .background(c.surfaceSunken, CircleShape)
                .border(1.dp, c.borderSubtle.copy(alpha = 0.45f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon ?: OxeIcons.Inbox, contentDescription = null, tint = c.textSecondary, modifier = Modifier.size(26.dp))
        }
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
        ) {
            Text(
                text = title,
                color = c.textPrimary,
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = OxeType.weightSemibold),
                textAlign = TextAlign.Center,
            )
            Text(
                text = text,
                color = c.textSecondary,
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
            )
        }
        if (action != null) {
            OxeButton(
                text = action.label,
                onClick = action.onClick,
                modifier = Modifier.padding(top = OxeSpace.space1),
                kind = OxeButtonKind.SECONDARY,
            )
        }
    }
}
