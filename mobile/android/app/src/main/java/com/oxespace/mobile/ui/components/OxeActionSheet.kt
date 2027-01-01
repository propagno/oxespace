package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeFonts
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType

@Composable
fun OxeConfirmDialog(
    title: String,
    message: String,
    confirm: String,
    dismiss: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    confirmKind: OxeButtonKind = OxeButtonKind.DANGER,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Oxe.colors.surfaceOverlay,
        titleContentColor = Oxe.colors.textPrimary,
        textContentColor = Oxe.colors.textSecondary,
        shape = MobileLayout.group,
        title = { Text(title) },
        text = { Text(message) },
        confirmButton = { OxeButton(confirm, onClick = onConfirm, kind = confirmKind) },
        dismissButton = { OxeButton(dismiss, onClick = onDismiss, kind = OxeButtonKind.GHOST) },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OxeActionSheet(onDismiss: () -> Unit, content: @Composable () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Oxe.colors.surfaceOverlay,
        contentColor = Oxe.colors.textPrimary,
        shape = MobileLayout.sheet,
    ) {
        content()
    }
}

/** Shared with Paparazzi so the actual scroll container and action targets are rendered without dialog animation. */
@Composable
fun OxeSheetBody(
    title: String,
    dismissLabel: String,
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().background(Oxe.colors.surfaceOverlay)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space2),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                title,
                modifier = Modifier.weight(1f).semantics { heading() },
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = OxeType.weightSemibold),
                color = Oxe.colors.textPrimary,
            )
            // Keep initial focus off the drag handle. Its tooltip can obscure the first command at large font scales.
            val closeFocus = remember { FocusRequester() }
            OxeIconButton(
                OxeIcons.Close, dismissLabel, onClick = onDismiss,
                modifier = Modifier.focusRequester(closeFocus),
            )
            LaunchedEffect(closeFocus) { closeFocus.requestFocus() }
        }
        content()
    }
}

@Composable
fun OxeActionRow(
    title: String,
    onClick: () -> Unit,
    subtitle: String? = null,
    icon: ImageVector? = null,
    command: Boolean = false,
    selected: Boolean? = null,
) {
    val c = Oxe.colors
    HorizontalDivider(color = c.borderSubtle)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .clip(MobileLayout.control)
            .then(
                if (selected == null) Modifier.clickable(role = Role.Button, onClick = onClick)
                else Modifier.selectable(selected = selected, role = Role.RadioButton, onClick = onClick),
            )
            .padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space3),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
    ) {
        if (selected != null) RadioButton(selected = selected, onClick = null)
        if (icon != null) Icon(icon, contentDescription = null, tint = c.textAccent, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
            Text(
                title,
                style = MaterialTheme.typography.bodyLarge,
                fontFamily = if (command) OxeFonts.mono else MaterialTheme.typography.bodyLarge.fontFamily,
                fontWeight = OxeType.weightSemibold,
                color = if (command) c.textAccent else c.textPrimary,
            )
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
        }
    }
}
