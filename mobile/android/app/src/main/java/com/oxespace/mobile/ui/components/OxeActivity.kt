package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.progressSemantics
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

/** A missing count means the source has not loaded. Never substitute a zero. */
@Composable
fun OxeFilterChip(label: String, count: Int?, selected: Boolean, highlightCount: Boolean, onClick: () -> Unit) {
    val c = Oxe.colors
    val shape = RoundedCornerShape(OxeRadius.lg)
    Box(
        Modifier.widthIn(min = 48.dp).heightIn(min = 48.dp)
            .clip(shape)
            .selectable(selected = selected, role = Role.Tab, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.heightIn(min = 38.dp)
                .background(if (selected) c.fillSelected else c.surfaceRaised, shape)
                .border(if (selected) 2.dp else 1.dp, if (selected) c.textPrimary else c.borderControl, shape)
                .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space1),
            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                label,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = c.textPrimary,
            )
            if (count != null) {
                Text(
                    count.toString(),
                    style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
                    color = if (highlightCount) c.attnFg else c.textSecondary,
                )
            }
        }
    }
}

/** The label gives the exact counts alongside the fraction read by accessibility services. */
@Composable
fun OxeProgress(label: String, fraction: Float, modifier: Modifier = Modifier) {
    val value = fraction.coerceIn(0f, 1f)
    val c = Oxe.colors
    Column(
        modifier.semantics(mergeDescendants = true) {}.progressSemantics(value),
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
    ) {
        Text(label, style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"), color = c.textSecondary)
        Box(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(OxeRadius.full)).background(c.fillSelected)) {
            Box(Modifier.fillMaxWidth(value).height(6.dp).background(c.textAccent))
        }
    }
}
