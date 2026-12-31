package com.oxespace.mobile.ui.live

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import com.oxespace.mobile.R
import com.oxespace.mobile.agents.AgentState
import com.oxespace.mobile.protocol.RemotePendingRequest
import com.oxespace.mobile.protocol.RemoteThreadSummary
import com.oxespace.mobile.protocol.RemoteWorkspace
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.ui.components.EmptyState
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.components.OxeListRow
import com.oxespace.mobile.ui.components.OxeTextField
import com.oxespace.mobile.ui.components.StatusGlyph
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace

private data class Entry(
    val id: String,
    val title: String,
    val context: String,
    val updated: Long,
    val state: AgentState,
)

@Composable
internal fun ConversationInbox(
    threads: List<RemoteThreadSummary>,
    workspaces: List<RemoteWorkspace>,
    requests: List<RemotePendingRequest>,
    home: LiveHomeState,
    desktopName: String,
    online: Boolean,
    drawerVisible: Boolean,
    onOpen: (String) -> Unit,
) {
    var filter by home.filter
    val query = filter.orEmpty().trim()
    val entries = remember(threads, workspaces) {
        val names = workspaces.associate { it.id to displaySafe(it.name, 80) }
        threads.map { thread ->
            val provider = providerName(displaySafe(thread.provider, 40))
            val context = listOfNotNull(provider, names[thread.workspaceId]).joinToString(" · ")
            Entry(thread.id, displaySafe(thread.title, 200), context, thread.updatedAt,
                threadAgentState(thread.status, thread.lastTurnStatus, thread.pendingRequests))
        }
    }
    val (active, recent) = remember(entries, query, online) {
        entries.filter { it.title.contains(query, true) || it.context.contains(query, true) }
            .partition { online && (it.state == AgentState.WORKING || it.state == AgentState.NEEDS_YOU) }
    }
    BackHandler(enabled = filter != null && !drawerVisible) { filter = null }
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(
            Modifier.fillMaxWidth().padding(start = OxeSpace.space5, end = OxeSpace.space2, bottom = OxeSpace.space1),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (filter == null) {
                Text(
                    stringResource(R.string.live_tabs_threads),
                    style = MaterialTheme.typography.headlineMedium,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                OxeIconButton(OxeIcons.Search, stringResource(R.string.live_find_chat), {
                    home.filtered.requestScrollToItem(0)
                    filter = ""
                })
            } else {
                val focus = remember { FocusRequester() }
                OxeTextField(
                    filter.orEmpty(), {
                        filter = it
                        home.filtered.requestScrollToItem(0)
                    },
                    modifier = Modifier.weight(1f).focusRequester(focus),
                    label = stringResource(R.string.live_find_chat),
                    singleLine = true,
                )
                LaunchedEffect(focus) { if (filter.isNullOrEmpty()) focus.requestFocus() }
                OxeIconButton(OxeIcons.Close, stringResource(R.string.live_end_search), { filter = null })
            }
        }
        if (active.isEmpty() && recent.isEmpty()) {
            EmptyState(
                title = stringResource(if (query.isEmpty()) R.string.live_empty_title else R.string.live_no_matches),
                text = if (query.isEmpty()) stringResource(R.string.live_empty_threads, desktopName) else stringResource(R.string.live_search_hint),
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            InboxRows(active, recent, requests, online, if (filter == null) home.conversations else home.filtered, onOpen)
        }
    }
}

@Composable
private fun InboxRows(
    active: List<Entry>,
    recent: List<Entry>,
    requests: List<RemotePendingRequest>,
    online: Boolean,
    state: LazyListState,
    onOpen: (String) -> Unit,
) {
    val enlarged = LocalDensity.current.fontScale > 1.3f
    val running = active.any { it.state == AgentState.WORKING }
    LazyColumn(
        state = state,
        contentPadding = PaddingValues(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
    ) {
        for ((group, entries) in listOf(R.string.live_in_progress to active, R.string.live_recent_chats to recent)) {
            if (entries.isEmpty()) continue
            if (active.isNotEmpty()) item(key = group, contentType = "group") {
                Row(
                    Modifier.padding(start = OxeSpace.space2, top = if (group == R.string.live_in_progress) OxeSpace.space1 else OxeSpace.space5, bottom = OxeSpace.space2)
                        .semantics(mergeDescendants = true) { heading() },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                ) {
                    if (group == R.string.live_in_progress) StatusGlyph(if (running) AgentState.WORKING else AgentState.NEEDS_YOU)
                    Text(stringResource(group), style = MaterialTheme.typography.labelLarge,
                        color = if (group == R.string.live_in_progress) Oxe.colors.textAccent else Oxe.colors.textSecondary)
                }
            }
            itemsIndexed(entries, key = { _, item -> item.id }, contentType = { _, _ -> "chat" }) { index, entry ->
                OxeListRow(
                    onClick = { onOpen(entry.id) },
                    modifier = Modifier.padding(top = OxeSpace.space0_5),
                    shape = MobileLayout.sectionRow(index, entries.lastIndex),
                    surface = if (online && entry.state == AgentState.NEEDS_YOU) Oxe.colors.attnBg else Oxe.colors.surfaceRaised,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
                        Text(entry.title, style = MaterialTheme.typography.titleMedium,
                            maxLines = if (enlarged) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
                        val context = if (enlarged) entry.context + " · " + shortAgeLabel(entry.updated) else entry.context
                        Text(context, style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textSecondary,
                            maxLines = if (enlarged) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
                        if (online && entry.state !in listOf(AgentState.IDLE, AgentState.FINISHED, AgentState.WORKING)) {
                            val request = if (entry.state == AgentState.NEEDS_YOU) requests.firstOrNull { it.threadId == entry.id } else null
                            Text(if (request == null) threadStateLabel(entry.state) else requestTitle(request),
                                style = MaterialTheme.typography.labelMedium, color = threadStateColor(entry.state))
                        }
                    }
                    if (!enlarged) Text(
                        shortAgeLabel(entry.updated), modifier = Modifier.padding(top = OxeSpace.space1),
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                        color = Oxe.colors.textMuted, maxLines = 1,
                    )
                }
            }
        }
    }
}
