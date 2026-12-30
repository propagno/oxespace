package com.oxespace.mobile.ui.live

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteChannel
import com.oxespace.mobile.protocol.RemoteChannelEvent
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.protocol.displaySafeBlock
import com.oxespace.mobile.protocol.live.ChannelLinesStore
import com.oxespace.mobile.ui.components.EmptyState
import com.oxespace.mobile.ui.components.OxeCard
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.components.OxeListRow
import com.oxespace.mobile.ui.components.OxeStatusPill
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace
import java.text.SimpleDateFormat
import java.util.Date

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChannelRow(channel: RemoteChannel, onOpen: () -> Unit) {
    val lead = stringResource(R.string.live_channel_lead)
    val busy = stringResource(R.string.live_channel_busy)
    val members = channel.members.joinToString(", ") { member ->
        val roles = listOfNotNull(lead.takeIf { member.lead }, busy.takeIf { member.busy })
        displaySafe(member.label, 40) + roles.joinToString("") { " · $it" }
    }
    val c = Oxe.colors
    OxeListRow(onClick = onOpen) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                Icon(OxeIcons.Channel, null, Modifier.size(20.dp), tint = c.textAccent)
                ChannelTitle(channel.name, Modifier.weight(1f))
                Icon(OxeIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.textAccent)
            }
            if (members.isNotBlank()) {
                Text(members, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
            }
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
            ) {
                if (channel.openTasks > 0) {
                    val count = channel.openTasks.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                    OxeStatusPill(pluralStringResource(R.plurals.live_channel_open_tasks, count, count), OxeIcons.Clock)
                }
                Text(shortAgeLabel(channel.updatedAt), style = MaterialTheme.typography.labelMedium, color = c.textSecondary)
            }
        }
    }
}

/** The desktop owns writes. No action in the feed can post or redirect to an unrelated conversation. */
@Composable
fun ChannelScreen(store: ChannelLinesStore, knownName: String?, desktopName: String, onBack: () -> Unit) {
    val state by store.state.collectAsStateWithLifecycle()
    val list = rememberLazyListState()
    val unavailable = state.gone
    val name = if (unavailable) null else state.name ?: knownName
    LaunchedEffect(state.lines.lastOrNull()?.seq) {
        if (state.lines.isNotEmpty() && !unavailable) list.animateScrollToItem(state.lines.size)
    }
    Scaffold(
        containerColor = Oxe.colors.surfaceCanvas,
        topBar = { ChannelBar(name, onBack) },
    ) { padding ->
        if (unavailable || state.name == null) {
            EmptyState(
                title = stringResource(R.string.live_channels),
                text = if (unavailable) stringResource(R.string.live_channel_gone, displaySafe(desktopName, 80))
                    else stringResource(R.string.live_loading),
                modifier = Modifier.padding(padding).verticalScroll(rememberScrollState()),
                icon = if (unavailable) OxeIcons.Info else OxeIcons.Clock,
            )
        } else {
            LazyColumn(
                Modifier.fillMaxSize().padding(padding),
                state = list,
                contentPadding = PaddingValues(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
            ) {
                item {
                    Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
                        if (state.purpose.isNotBlank()) {
                            Text(displaySafeBlock(state.purpose, 500), style = MaterialTheme.typography.titleMedium, color = Oxe.colors.textPrimary)
                        }
                        Text(stringResource(R.string.live_channel_read_only), style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textSecondary)
                        if (state.hasMore) {
                            Text(stringResource(R.string.live_channel_older), style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textSecondary)
                        }
                    }
                }
                if (state.lines.isEmpty()) {
                    item {
                        OxeCard {
                            Icon(OxeIcons.OxeChat, null, tint = Oxe.colors.textSecondary)
                            Text(stringResource(R.string.live_channel_empty), style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textPrimary)
                        }
                    }
                }
                items(state.lines, key = { it.seq }) { line -> ChannelEventCard(line) }
            }
        }
    }
}

// Android can treat a slug as one word. Only the painted label gets extra break opportunities.
internal fun channelDisplayLabel(label: String) = buildString {
    label.forEachIndexed { index, ch ->
        append(ch)
        if (ch in "-_./" && label.getOrNull(index + 1)?.isLetterOrDigit() == true) append('\u200B')
    }
}

@Composable
private fun ChannelTitle(name: String, modifier: Modifier, isHeading: Boolean = false) {
    val label = displaySafe(name, 80)
    Text(
        remember(label) { channelDisplayLabel(label) },
        modifier.clearAndSetSemantics {
            text = AnnotatedString(label)
            if (isHeading) heading()
        },
        style = MaterialTheme.typography.titleMedium,
        color = Oxe.colors.textPrimary,
    )
}

@Composable
private fun ChannelBar(name: String?, onBack: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(Oxe.colors.surfaceRaised)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
            .padding(end = OxeSpace.space4, top = OxeSpace.space1, bottom = OxeSpace.space1),
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OxeIconButton(icon = OxeIcons.ArrowLeft, contentDescription = stringResource(R.string.live_back), onClick = onBack)
        Column(
            Modifier.weight(1f).padding(vertical = OxeSpace.space1),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
        ) {
            if (!name.isNullOrBlank()) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
                    verticalAlignment = Alignment.Top,
                ) {
                    Icon(OxeIcons.Channel, null, Modifier.size(OxeSpace.space5), tint = Oxe.colors.textAccent)
                    ChannelTitle(
                        name,
                        Modifier.weight(1f).heightIn(max = 120.dp).verticalScroll(rememberScrollState()),
                        isHeading = true,
                    )
                }
            }
            OxeStatusPill(stringResource(R.string.live_read_only), OxeIcons.Lock)
        }
    }
}

@Composable
private fun ChannelEventCard(line: RemoteChannelEvent) {
    val who = when (line.from) {
        "person" -> stringResource(R.string.live_channel_person)
        "system" -> stringResource(R.string.live_channel_system)
        else -> displaySafe(line.label ?: "?", 60)
    }
    val kind = kindLabel(line.kind)?.let { " · " + stringResource(it) }.orEmpty()
    val icon = when {
        line.kind == "failed" -> OxeIcons.Danger
        line.from == "person" -> OxeIcons.Monitor
        line.from == "system" -> OxeIcons.Info
        else -> OxeIcons.OxeChat
    }
    val c = Oxe.colors
    val tint = when {
        line.kind == "failed" -> c.intentDangerFg
        line.from == "system" -> c.textSecondary
        else -> c.textAccent
    }
    val locale = LocalConfiguration.current.locales[0]
    val time = remember(line.createdAt, locale) { SimpleDateFormat("HH:mm", locale).format(Date(line.createdAt)) }
    Column(
        Modifier.fillMaxWidth()
            .background(
                when {
                    line.kind == "failed" -> c.intentDangerBg
                    line.from == "person" -> c.accentSoft
                    else -> c.surfaceRaised
                },
                if (line.from == "person") MobileLayout.prompt else MobileLayout.group,
            )
            .padding(OxeSpace.space3)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
            Icon(icon, null, Modifier.size(18.dp), tint = tint)
            Text(who + kind, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = tint)
            Text(time, style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"), color = c.textSecondary)
        }
        if (line.text.isNotBlank()) {
            Text(displaySafeBlock(line.text, 4_000), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        }
        if (line.truncated == true) OxeStatusPill(stringResource(R.string.live_channel_truncated), OxeIcons.Warning)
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
