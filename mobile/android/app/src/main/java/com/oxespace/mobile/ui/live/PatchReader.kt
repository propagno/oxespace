package com.oxespace.mobile.ui.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteToolDiff
import com.oxespace.mobile.ui.components.OxeButton
import com.oxespace.mobile.ui.components.OxeButtonKind
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe

/** A tool patch is a bounded snapshot, never a request for repository access. */
@Composable
internal fun PatchAction(diff: RemoteToolDiff) {
    var reading by remember { mutableStateOf(false) }
    OxeButton(stringResource(R.string.live_changes), { reading = true }, kind = OxeButtonKind.GHOST)
    if (reading) Dialog(
        onDismissRequest = { reading = false },
        properties = DialogProperties(
            securePolicy = SecureFlagPolicy.SecureOn,
            usePlatformDefaultWidth = false,
            dismissOnClickOutside = false,
        ),
    ) {
        PatchReader(diff) { reading = false }
    }
}

@Composable
internal fun PatchReader(diff: RemoteToolDiff, onBack: () -> Unit) {
    Surface(Modifier.fillMaxSize(), color = Oxe.colors.surfaceCanvas, contentColor = Oxe.colors.textPrimary) {
        Column(Modifier.safeDrawingPadding()) {
            Row(Modifier.background(Oxe.colors.surfaceRaised), verticalAlignment = Alignment.CenterVertically) {
                OxeIconButton(OxeIcons.ArrowLeft, stringResource(R.string.live_back), onBack)
                Text(
                    stringResource(R.string.live_patch),
                    Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.titleMedium,
                )
            }
            ToolDiffView(diff, Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(MobileLayout.gutter))
        }
    }
}
