package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeColors
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

/** One accessible target for the entire option, including its description. */
@Composable
fun OxeChoiceRow(
    label: String,
    description: String?,
    single: Boolean,
    picked: Boolean,
    pick: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = Oxe.colors
    val optionShape = RoundedCornerShape(OxeRadius.xl)
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(optionShape)
            .background(if (picked) c.accentSoft else c.surfaceRaised)
            .border(1.dp, c.choiceBorder(picked), optionShape)
            .then(
                if (single) Modifier.selectable(selected = picked, role = Role.RadioButton) { pick(true) }
                else Modifier.toggleable(value = picked, role = Role.Checkbox) { pick(it) },
            )
            .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
    ) {
        if (single) RadioButton(selected = picked, onClick = null) else Checkbox(checked = picked, onCheckedChange = null)
        Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5)) {
            Text(
                label,
                style = MaterialTheme.typography.bodyLarge,
                color = c.textPrimary,
            )
            description?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
        }
    }
}

internal fun OxeColors.choiceBorder(picked: Boolean) = if (picked) accent else borderControl
