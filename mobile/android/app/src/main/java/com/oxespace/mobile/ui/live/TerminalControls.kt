package com.oxespace.mobile.ui.live

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import com.oxespace.mobile.R
import com.oxespace.mobile.ui.components.OxeActionRow
import com.oxespace.mobile.ui.components.OxeSheetBody
import com.oxespace.mobile.ui.components.OxeStatusPill
import com.oxespace.mobile.ui.icons.OxeIcons

@Composable
internal fun TerminalPermission(writable: Boolean, compact: Boolean = false) {
    OxeStatusPill(
        label = stringResource(if (writable) R.string.live_phone_write else R.string.live_read_only),
        icon = if (writable) OxeIcons.CheckCircle else OxeIcons.Lock,
        compact = compact,
    )
}

@Composable
internal fun TerminalOptions(
    size: TerminalTextSize,
    writable: Boolean,
    onSelect: (TerminalTextSize) -> Unit,
    onDismiss: () -> Unit,
    onCopy: (() -> Unit)? = null,
) {
    OxeSheetBody(
        title = stringResource(R.string.terminal_text_size),
        dismissLabel = stringResource(R.string.terminal_close_options),
        onDismiss = onDismiss,
    ) {
        TerminalPermission(writable)
        Column(Modifier.selectableGroup()) {
            for (option in TerminalTextSize.entries) {
                OxeActionRow(
                    title = stringResource(sizeLabel(option)),
                    selected = option == size,
                    onClick = { onSelect(option) },
                )
            }
        }
        if (onCopy != null) {
            OxeActionRow(
                title = stringResource(R.string.terminal_copy_screen),
                icon = OxeIcons.Copy,
                onClick = onCopy,
            )
        }
    }
}
