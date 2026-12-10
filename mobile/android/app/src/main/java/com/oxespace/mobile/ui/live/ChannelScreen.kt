package com.oxespace.mobile.ui.live

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteChannelEvent
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.protocol.displaySafeBlock
import com.oxespace.mobile.protocol.live.ChannelLinesStore
import com.oxespace.mobile.ui.components.EmptyState
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

private const val CHANNEL_PERSON_ACCENT_TINT = 0.08f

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
        containerColor = Oxe.colors.surfaceCanvas,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Oxe.colors.surfaceCanvas),
                title = {
                    Text(
                        displaySafe(state.name ?: knownName.orEmpty(), 60),
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.semantics { heading() },
                    )
                },
                navigationIcon = {
                    OxeIconButton(
                        icon = ImageVector.vectorResource(R.drawable.ic_back),
                        contentDescription = stringResource(R.string.live_back),
                        onClick = onBack,
                    )
                },
            )
        },
    ) { padding ->
        when {
            state.gone -> EmptyState(title = stringResource(R.string.live_channels), text = stringResource(R.string.live_channel_gone, desktopName), modifier = Modifier.padding(padding))
            state.name == null -> EmptyState(title = stringResource(R.string.live_channels), text = stringResource(R.string.live_loading), modifier = Modifier.padding(padding))
            else -> LazyColumn(
                Modifier.fillMaxSize().padding(padding),
                state = list,
                contentPadding = PaddingValues(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
            ) {
                item {
                    val bannerShape = RoundedCornerShape(OxeRadius.xl)
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(bannerShape)
                            .background(Oxe.colors.surfaceRaised, bannerShape)
                            .border(1.dp, Oxe.colors.borderSubtle.copy(alpha = 0.42f), bannerShape)
                            .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
                        verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
                    ) {
                        if (state.purpose.isNotBlank()) {
                            Text(
                                displaySafeBlock(state.purpose, 500),
                                style = MaterialTheme.typography.bodyMedium,
                                color = Oxe.colors.textPrimary,
                            )
                        }
                        Text(
                            stringResource(R.string.live_channel_read_only),
                            style = MaterialTheme.typography.labelMedium,
                            color = Oxe.colors.textSecondary,
                        )
                        if (state.hasMore) {
                            Text(
                                stringResource(R.string.live_channel_older),
                                style = MaterialTheme.typography.labelMedium,
                                color = Oxe.colors.textMuted,
                            )
                        }
                    }
                }
                if (state.lines.isEmpty()) {
                    item {
                        Text(
                            stringResource(R.string.live_channel_empty),
                            style = MaterialTheme.typography.bodyMedium,
                            color = Oxe.colors.textSecondary,
                            modifier = Modifier.padding(vertical = OxeSpace.space2),
                        )
                    }
                }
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
    val isFailed = line.kind == "failed"

    when (line.from) {
        "person" -> {
            val bubbleShape = RoundedCornerShape(OxeRadius.xl)
            Box(
                Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
                contentAlignment = Alignment.CenterEnd,
            ) {
                Column(
                    Modifier
                        .widthIn(max = 300.dp)
                        .clip(bubbleShape)
                        .background(lerp(Oxe.colors.surfaceCanvas, Oxe.colors.accent, CHANNEL_PERSON_ACCENT_TINT), bubbleShape)
                        .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
                    verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
                ) {
                    Text(
                        who + kind,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Medium,
                        color = if (isFailed) Oxe.colors.intentDangerFg else Oxe.colors.textAccent,
                    )
                    if (text.isNotBlank()) {
                        Text(text, style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textPrimary)
                    }
                }
            }
        }
        "system" -> {
            val stripShape = RoundedCornerShape(OxeRadius.lg)
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(stripShape)
                    .background(Oxe.colors.surfaceChrome, stripShape)
                    .border(1.dp, Oxe.colors.borderSubtle.copy(alpha = 0.42f), stripShape)
                    .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2)
                    .semantics { liveRegion = LiveRegionMode.Polite },
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5),
            ) {
                Text(
                    who + kind,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (isFailed) Oxe.colors.intentDangerFg else Oxe.colors.textMuted,
                )
                if (text.isNotBlank()) {
                    Text(text, style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textSecondary)
                }
            }
        }
        else -> {
            val cardShape = RoundedCornerShape(OxeRadius.xl)
            val stroke = if (isFailed) Oxe.colors.intentDangerBorder.copy(alpha = 0.55f) else Oxe.colors.borderSubtle.copy(alpha = 0.42f)
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(cardShape)
                    .background(Oxe.colors.surfaceRaised, cardShape)
                    .border(1.dp, stroke, cardShape)
                    .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3)
                    .semantics { liveRegion = LiveRegionMode.Polite },
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
            ) {
                Text(
                    who + kind,
                    style = MaterialTheme.typography.labelLarge,
                    color = if (isFailed) Oxe.colors.intentDangerFg else Oxe.colors.textSecondary,
                )
                if (text.isNotBlank()) {
                    Text(text, style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textPrimary)
                }
            }
        }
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
