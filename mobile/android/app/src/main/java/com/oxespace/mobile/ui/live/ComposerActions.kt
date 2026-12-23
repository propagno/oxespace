package com.oxespace.mobile.ui.live

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.oxespace.mobile.R
import com.oxespace.mobile.ui.components.OxeActionRow
import com.oxespace.mobile.ui.components.OxeSheetBody
import com.oxespace.mobile.ui.icons.OxeIcons

/** Prefixes are protocol input, never translated and never submitted by the sheet. */
internal enum class ComposerShortcut(val prefix: String, val description: Int) {
    PLAN("/plan", R.string.composer_plan),
    STATUS("/status", R.string.composer_status),
    COMPACT("/compact", R.string.composer_compact),
    ;

    fun insertInto(draft: String): String = "$prefix ${draft.trimStart()}"
}

@Composable
internal fun ComposerActions(
    onDismiss: () -> Unit,
    onPaste: () -> Unit,
    onCommand: (ComposerShortcut) -> Unit,
) {
    OxeSheetBody(
        title = stringResource(R.string.composer_quick_actions),
        dismissLabel = stringResource(R.string.composer_dismiss_actions),
        onDismiss = onDismiss,
    ) {
        OxeActionRow(
            title = stringResource(R.string.composer_paste),
            icon = OxeIcons.Copy,
            onClick = onPaste,
        )
        for (shortcut in ComposerShortcut.entries) {
            OxeActionRow(
                title = shortcut.prefix,
                subtitle = stringResource(shortcut.description),
                command = true,
                onClick = { onCommand(shortcut) },
            )
        }
    }
}
