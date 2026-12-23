package com.oxespace.mobile.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType

/** A quiet card with one optional way back. The Ramo is decorative. */
@Composable
fun EmptyState(
    title: String,
    text: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    action: NoticeAction? = null,
) {
    Box(modifier.padding(OxeSpace.space4)) {
        EmptyCard(title, text, icon, action)
    }
}

@Composable
private fun EmptyCard(title: String, text: String, icon: ImageVector?, action: NoticeAction?) {
    val c = Oxe.colors
    OxeCard {
        if (icon == null) OxeMark(size = 32.dp)
        else Icon(icon, contentDescription = null, tint = c.textSecondary, modifier = Modifier.size(32.dp))
        Text(
            text = title,
            color = c.textPrimary,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = OxeType.weightSemibold),
            modifier = Modifier.semantics { heading() },
        )
        Text(text = text, color = c.textSecondary, style = MaterialTheme.typography.bodyMedium)
        if (action != null) {
            OxeButton(
                text = action.label,
                onClick = action.onClick,
                modifier = Modifier.fillMaxWidth(),
                kind = OxeButtonKind.SECONDARY,
            )
        }
    }
}
