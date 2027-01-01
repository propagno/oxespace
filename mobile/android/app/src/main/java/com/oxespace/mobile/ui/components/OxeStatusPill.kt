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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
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
    tone: StatusTone = StatusTone.Neutral,
) {
    val c = Oxe.colors
    val (fill, ink) = when (tone) {
        StatusTone.Neutral -> Color.Transparent to c.textSecondary
        StatusTone.Warning -> c.intentWarningBg to c.intentWarningFg
        StatusTone.Failure -> c.intentDangerBg to c.intentDangerFg
    }
    Row(
        modifier
            .background(fill, RoundedCornerShape(OxeRadius.sm))
            .padding(horizontal = if (tone == StatusTone.Neutral) OxeSpace.space0_5 else OxeSpace.space2, vertical = OxeSpace.space0_5),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
    ) {
        Icon(icon, contentDescription = if (compact) label else null, tint = ink, modifier = Modifier.size(16.dp))
        if (!compact) Text(label, style = MaterialTheme.typography.labelSmall, color = ink)
    }
}

enum class StatusTone { Neutral, Warning, Failure }
