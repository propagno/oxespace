package com.oxespace.mobile.ui.live

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteChannelEvent
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.protocol.displaySafeBlock
import com.oxespace.mobile.protocol.live.ChannelLinesStore
import com.oxespace.mobile.ui.components.EmptyState
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace

/**
 * Front C/D2 · One channel, read-only: who said what, newest at the bottom. There is no composer on purpose; the
 * person writes in a channel on the desktop, where the text is theirs (window origin), never from the phone.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChannelScreen(store: ChannelLinesStore, knownName: String?, desktopName: String, onBack: () -> Unit) {
    val state by store.state.collectAsStateWithLifecycle()
    val list = rememberLazyListState()
    LaunchedEffect(state.lines.lastOrNull()?.seq) { if (state.lines.isNotEmpty()) list.animateScrollToItem(state.lines.size) }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(displaySafe(state.name ?: knownName.orEmpty(), 60), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() }) },
                navigationIcon = { OxeIconButton(icon = ImageVector.vectorResource(R.drawable.ic_back), contentDescription = stringResource(R.string.live_back), onClick = onBack) },
            )
        },
    ) { padding ->
        when {
            state.gone -> EmptyState(title = stringResource(R.string.live_channels), text = stringResource(R.string.live_channel_gone, desktopName), modifier = Modifier.padding(padding))
            state.name == null -> EmptyState(title = stringResource(R.string.live_channels), text = stringResource(R.string.live_loading), modifier = Modifier.padding(padding))
            else -> LazyColumn(Modifier.fillMaxSize().padding(padding), state = list, contentPadding = PaddingValues(vertical = OxeSpace.space2)) {
                item {
                    Column(Modifier.fillMaxWidth().padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space2), verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
                        if (state.purpose.isNotBlank()) Text(displaySafeBlock(state.purpose, 500), style = MaterialTheme.typography.bodyMedium)
                        Text(stringResource(R.string.live_channel_read_only), style = MaterialTheme.typography.labelMedium, color = Oxe.colors.textSecondary)
                        if (state.hasMore) Text(stringResource(R.string.live_channel_older), style = MaterialTheme.typography.labelMedium, color = Oxe.colors.textSecondary)
                    }
                }
                if (state.lines.isEmpty()) item { Text(stringResource(R.string.live_channel_empty), style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textSecondary, modifier = Modifier.padding(OxeSpace.space4)) }
                items(state.lines, key = { it.seq }) { line -> Line(line) }
            }
        }
    }
}

@Composable
private fun Line(line: RemoteChannelEvent) {
    val who = when (line.from) {
        "person" -> stringResource(R.string.live_channel_person)
        "system" -> stringResource(R.string.live_channel_system)
        else -> displaySafe(line.label ?: "?", 60)
    }
    val kind = kindLabel(line.kind)?.let { " · " + stringResource(it) }.orEmpty()
    val text = displaySafeBlock(line.text, 4_000) + if (line.truncated == true) " " + stringResource(R.string.live_channel_truncated) else ""
    Column(Modifier.fillMaxWidth().padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space2).semantics { liveRegion = LiveRegionMode.Polite }) {
        Text(who + kind, style = MaterialTheme.typography.labelLarge, color = if (line.kind == "failed") Oxe.colors.intentDangerFg else Oxe.colors.textSecondary)
        if (text.isNotBlank()) Text(text, style = MaterialTheme.typography.bodyMedium)
    }
}

@StringRes
private fun kindLabel(kind: String): Int? = when (kind) {
    "assigned" -> R.string.live_channel_kind_assigned
    "result" -> R.string.live_channel_kind_result
    "failed" -> R.string.live_channel_kind_failed
    "interrupted" -> R.string.live_channel_kind_interrupted
    "cancelled" -> R.string.live_channel_kind_cancelled
    "transferred" -> R.string.live_channel_kind_transferred
    "note" -> R.string.live_channel_kind_note
    else -> null
}
