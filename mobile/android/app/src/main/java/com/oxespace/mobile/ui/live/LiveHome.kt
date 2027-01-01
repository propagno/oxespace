package com.oxespace.mobile.ui.live

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.R
import com.oxespace.mobile.agents.AgentState
import com.oxespace.mobile.agents.AgentTapTarget
import com.oxespace.mobile.agents.AgentsScreen
import com.oxespace.mobile.agents.AgentsTabIcon
import com.oxespace.mobile.agents.AgentsViewModel
import com.oxespace.mobile.protocol.RemoteChannel
import com.oxespace.mobile.protocol.RemoteDelegation
import com.oxespace.mobile.protocol.RemoteJob
import com.oxespace.mobile.protocol.RemotePane
import com.oxespace.mobile.protocol.RemotePendingRequest
import com.oxespace.mobile.protocol.RemoteThreadSummary
import com.oxespace.mobile.protocol.RemoteWorkspace
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.ui.SecureScreen
import com.oxespace.mobile.ui.UnpairDialog
import com.oxespace.mobile.ui.components.EmptyState
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.OxeListRow
import com.oxespace.mobile.ui.components.OxeMark
import com.oxespace.mobile.ui.components.ProviderAvatar
import com.oxespace.mobile.ui.components.StatusGlyph
import com.oxespace.mobile.ui.components.WorkspaceChip
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeFonts
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType
import kotlinx.coroutines.launch

/** The header's gear keeps the 48 dp touch target. */
private val HeaderTarget = 48.dp

private val DrawerWidth = 300.dp
private val DrawerItemHeight = OxeSpace.space12
private const val DrawerRecentLimit = 10

/** 1.5.2 A8 (OXE-102 CA-3): the queue is the first tab of the bottom bar and the one the home opens on. */
enum class LiveTab { REQUESTS, THREADS, TERMINALS, TASKS, AGENTS }

/** Retain only navigation while details replace the home. Menus and confirmations stay local. */
class LiveHomeState internal constructor(
    internal val selected: MutableState<LiveTab>,
    internal val conversations: LazyListState,
) {
    // Navigation only. Never persist a search term in the OS saved-state bundle.
    internal val filter = mutableStateOf<String?>(null)
    internal val filtered = LazyListState()
}

@Composable
fun rememberLiveHomeState(initialTab: LiveTab = LiveTab.REQUESTS): LiveHomeState {
    val selected = rememberSaveable { mutableStateOf(initialTab) }
    val conversations = rememberLazyListState()
    return remember(selected, conversations) { LiveHomeState(selected, conversations) }
}

/** The connected home: conversations, requests waiting, terminals and background work on the paired desktop. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LiveHome(
    desktopName: String,
    /** Why the live data may be stale (reconnecting, unreachable, off the LAN), or null when connected. */
    banner: String?,
    live: LiveRepository,
    onOpenThread: (String) -> Unit,
    onOpenRequest: (RemotePendingRequest) -> Unit,
    onOpenTerminal: (RemotePane) -> Unit,
    onEnterAddress: () -> Unit,
    onUnpair: () -> Unit,
    initialTab: LiveTab = LiveTab.REQUESTS,
    /** The phone's own Settings (T-P1.7), one tap on the header's gear (OXE-102 CA-1). */
    onSettings: () -> Unit = {},
    /** Only the notice can wait. An offline banner still disables the queue immediately. */
    showWarning: Boolean = true,
    /** Front C/D2: a channel from the Tasks tab, read-only. */
    onOpenChannel: (RemoteChannel) -> Unit = {},
    conversationFirst: Boolean = false,
    connectionLabel: String? = null,
    onConnectionHelp: (() -> Unit)? = null,
    homeState: LiveHomeState = rememberLiveHomeState(if (conversationFirst) LiveTab.THREADS else initialTab),
) {
    var tab by homeState.selected
    val threads by live.threads.threads.collectAsStateWithLifecycle()
    val requests by live.pendingRequests.items.collectAsStateWithLifecycle()
    val verified by live.pendingRequests.current.collectAsStateWithLifecycle()
    val workspaces by live.workspaces.items.collectAsStateWithLifecycle()
    val jobs by live.jobs.items.collectAsStateWithLifecycle()
    val delegations by live.delegations.items.collectAsStateWithLifecycle()
    val channelsState by live.channels.state.collectAsStateWithLifecycle()
    val channels = (channelsState as? com.oxespace.mobile.protocol.live.ChannelsState.On)?.channels.orEmpty()
    var menu by rememberSaveable { mutableStateOf(false) }
    var drawerMenu by rememberSaveable { mutableStateOf(false) }
    var confirmingUnpair by rememberSaveable { mutableStateOf(false) }
    if (confirmingUnpair) UnpairDialog(desktopName, onConfirm = { confirmingUnpair = false; onUnpair() }, onDismiss = { confirmingUnpair = false })

    val drawerState = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val drawerVisible = drawerState.currentValue != DrawerValue.Closed ||
        drawerState.targetValue != DrawerValue.Closed ||
        drawerState.isAnimationRunning

    BackHandler(enabled = conversationFirst && tab != LiveTab.THREADS && !drawerVisible) {
        tab = LiveTab.THREADS
    }
    BackHandler(enabled = drawerVisible) { scope.launch { drawerState.close() } }
    ModalNavigationDrawer(
        drawerState = drawerState,
        scrimColor = Oxe.colors.scrim,
        drawerContent = {
            ModalDrawerSheet(
                modifier = Modifier.width(DrawerWidth),
                drawerContainerColor = Oxe.colors.surfaceChrome,
                drawerContentColor = Oxe.colors.textPrimary,
            ) {
                if (drawerVisible) {
                    LiveDrawerContent(
                        desktopName = desktopName,
                        banner = banner,
                        selectedTab = tab,
                        pendingCount = requests.size,
                        recentThreads = threads.take(DrawerRecentLimit),
                        drawerMenuExpanded = drawerMenu,
                        onSelectTab = { next ->
                            tab = next
                            scope.launch { drawerState.close() }
                        },
                        onOpenThread = { id ->
                            scope.launch { drawerState.close() }
                            onOpenThread(id)
                        },
                        onClose = { scope.launch { drawerState.close() } },
                        onSettings = {
                            scope.launch { drawerState.close() }
                            onSettings()
                        },
                        onMenuToggle = { drawerMenu = it },
                        onEnterAddress = {
                            drawerMenu = false
                            scope.launch { drawerState.close() }
                            onEnterAddress()
                        },
                        onUnpair = {
                            drawerMenu = false
                            scope.launch { drawerState.close() }
                            confirmingUnpair = true
                        },
                    )
                }
            }
        },
    ) {
        Scaffold(
            containerColor = Oxe.colors.surfaceCanvas,
            topBar = {
                Column(Modifier.background(Oxe.colors.surfaceCanvas)) {
                    val enlarged = LocalDensity.current.fontScale > 1.3f
                    TopAppBar(
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = Oxe.colors.surfaceRaised,
                            scrolledContainerColor = Oxe.colors.surfaceRaised,
                            titleContentColor = Oxe.colors.textPrimary,
                            navigationIconContentColor = Oxe.colors.textPrimary,
                            actionIconContentColor = Oxe.colors.textPrimary,
                        ),
                        navigationIcon = {
                            OxeIconButton(
                                icon = OxeIcons.Menu,
                                contentDescription = stringResource(R.string.live_navigation),
                                onClick = { scope.launch { drawerState.open() } },
                                modifier = Modifier.size(HeaderTarget),
                            )
                        },
                        title = {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                StatusDot(color = if (banner == null) Oxe.colors.intentSuccessSolid else Oxe.colors.intentWarningSolid)
                                Column {
                                    Text(
                                        desktopName,
                                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                                        color = Oxe.colors.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.semantics { heading() },
                                    )
                                    // Connected is said too, not only the problems: the header always tells how the phone reaches the computer.
                                    if (banner == null && !enlarged) {
                                        Text(
                                            connectionLabel ?: stringResource(R.string.live_connected_hint),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = Oxe.colors.textMuted,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        },
                        actions = {
                            OxeIconButton(
                                icon = OxeIcons.Settings,
                                contentDescription = stringResource(R.string.live_menu_settings),
                                onClick = onSettings,
                                modifier = Modifier.size(HeaderTarget),
                            )
                            if (conversationFirst) {
                                val count = requests.size
                                val hint = if (count > 0) pluralStringResource(R.plurals.live_requests_badge, count, count) else null
                                // Keep the count inside the touch target even at maximum font scale.
                                Row(
                                    Modifier
                                        .heightIn(min = HeaderTarget)
                                        .clip(MobileLayout.group)
                                        .clickable(role = Role.Button) { tab = LiveTab.REQUESTS }
                                        .semantics { if (hint != null) stateDescription = hint }
                                        .padding(horizontal = OxeSpace.space3),
                                    horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(
                                        OxeIcons.Bell,
                                        contentDescription = stringResource(R.string.live_tabs_requests),
                                        modifier = Modifier.size(OxeSpace.space6),
                                    )
                                    if (count > 0) Badge(
                                        containerColor = Oxe.colors.attnBg,
                                        contentColor = Oxe.colors.attnFg,
                                        modifier = Modifier.clearAndSetSemantics { },
                                    ) { Text(count.toString(), maxLines = 1) }
                                }
                            } else Box {
                                OxeIconButton(
                                    icon = ImageVector.vectorResource(R.drawable.ic_more),
                                    contentDescription = stringResource(R.string.live_menu),
                                    onClick = { menu = true },
                                )
                                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                    DropdownMenuItem(text = { Text(stringResource(R.string.home_enter_address)) }, onClick = { menu = false; onEnterAddress() })
                                    DropdownMenuItem(text = { Text(stringResource(R.string.home_unpair)) }, onClick = { menu = false; confirmingUnpair = true })
                                }
                            }
                        },
                    )
                    // At large text sizes the title and hint cannot share the fixed app bar height.
                    if (banner == null && enlarged) {
                        Text(
                            connectionLabel ?: stringResource(R.string.live_connected_hint),
                            style = MaterialTheme.typography.labelSmall,
                            color = Oxe.colors.textMuted,
                            maxLines = 2,
                            modifier = Modifier.padding(horizontal = OxeSpace.space4),
                        )
                    }
                    if (banner != null && showWarning) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space1)
                                .clip(RoundedCornerShape(OxeRadius.lg))
                                .background(Oxe.colors.intentWarningBg)
                                .then(
                                    if (onConnectionHelp == null) Modifier else Modifier.clickable(
                                        role = Role.Button, onClickLabel = stringResource(R.string.settings_cant_connect_title),
                                        onClick = onConnectionHelp,
                                    ).heightIn(min = OxeSpace.space12),
                                )
                                .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
                            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            StatusDot(color = Oxe.colors.intentWarningSolid)
                            Column(Modifier.weight(1f)) {
                                Text(
                                    banner,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = Oxe.colors.intentWarningFg,
                                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                                )
                                if (enlarged && onConnectionHelp != null) SetupLabel()
                            }
                            if (!enlarged && onConnectionHelp != null) SetupLabel()
                        }
                    }
                }
            },
            bottomBar = {
                if (!conversationFirst) Column(Modifier.background(Oxe.colors.surfaceCanvas)) {
                    HorizontalDivider(color = Oxe.colors.borderSubtle)
                    BoxWithConstraints {
                        val labels = LiveTab.entries.map { stringResource(it.label) }
                        val labelStyle = MaterialTheme.typography.labelMedium
                        val fit = tabBarFit(labels, labelStyle, maxWidth)
                        NavigationBar(
                            containerColor = Oxe.colors.surfaceCanvas,
                            tonalElevation = 0.dp,
                        ) {
                            LiveTab.entries.forEachIndexed { index, item ->
                                val label = labels[index]
                                val selected = tab == item
                                val showLabel = !fit.compact || selected
                                val waiting = if (item == LiveTab.REQUESTS && requests.isNotEmpty()) {
                                    pluralStringResource(R.plurals.live_requests_badge, requests.size, requests.size)
                                } else {
                                    null
                                }
                                NavigationBarItem(
                                    selected = selected,
                                    onClick = { tab = item },
                                    colors = NavigationBarItemDefaults.colors(
                                        selectedIconColor = Oxe.colors.textPrimary,
                                        selectedTextColor = Oxe.colors.textPrimary,
                                        indicatorColor = Oxe.colors.fillSelected,
                                        unselectedIconColor = Oxe.colors.textMuted,
                                        unselectedTextColor = Oxe.colors.textMuted,
                                    ),
                                    // TalkBack reads the count with the tab, not only the bare number of the badge. When the
                                    // labels don't fit (BRD-07), the open tab is wider so its label is whole.
                                    // An icon-only tab keeps its name for TalkBack, on the tab itself so it reads as before.
                                    modifier = Modifier.weight(if (fit.compact && selected) fit.openWeight else 1f)
                                        .semantics {
                                            if (!showLabel) contentDescription = label
                                            if (waiting != null) stateDescription = waiting
                                        },
                                    alwaysShowLabel = !fit.compact,
                                    // One line that shrinks with large text, never under 11 sp and never cut in a word.
                                    label = if (showLabel) {
                                        {
                                            BasicText(
                                                label,
                                                style = labelStyle.copy(color = LocalContentColor.current),
                                                maxLines = 1,
                                                softWrap = false,
                                                overflow = TextOverflow.Ellipsis,
                                                autoSize = TextAutoSize.StepBased(minFontSize = OxeType.text2xs, maxFontSize = labelStyle.fontSize),
                                            )
                                        }
                                    } else {
                                        null
                                    },
                                    icon = {
                                        if (waiting != null) {
                                            BadgedBox(badge = { Badge(containerColor = Oxe.colors.attnBg, contentColor = Oxe.colors.attnFg, modifier = Modifier.clearAndSetSemantics { }) { Text("${requests.size}") } }) {
                                                Icon(item.icon, contentDescription = null)
                                            }
                                        } else {
                                            Icon(item.icon, contentDescription = null)
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            },
        ) { padding ->
            Column(Modifier.fillMaxSize().padding(padding)) {
                if (conversationFirst && tab != LiveTab.THREADS) Text(
                    stringResource(tab.label),
                    modifier = Modifier.padding(horizontal = OxeSpace.space5, vertical = OxeSpace.space1).semantics { heading() },
                    style = MaterialTheme.typography.headlineMedium,
                    color = Oxe.colors.textPrimary,
                )
                val content = Modifier.fillMaxSize()
                when (tab) {
                    LiveTab.THREADS -> if (conversationFirst) {
                        ConversationInbox(
                            threads, workspaces, requests, homeState, desktopName, banner == null || !showWarning,
                            drawerVisible, onOpenThread,
                        )
                    } else ListOrEmpty(
                        threads, stringResource(R.string.live_empty_threads, desktopName), content,
                        listState = homeState.conversations, itemKey = { it.id },
                    ) { ThreadRow(it, workspaces, requests, banner == null || !showWarning, onOpenThread) }
                    LiveTab.REQUESTS -> {
                        // SECURITY #236: each row shows the request's command, the same thing the request screen keeps out of Recents.
                        SecureScreen()
                        // 1.5.2 A7 (OXE-134): the "Precisa de você" queue, answered on the card.
                        if (verified == null && requests.isEmpty()) {
                            EmptyState(
                                title = stringResource(R.string.needs_you_title),
                                text = stringResource(R.string.request_refreshing),
                                modifier = content.verticalScroll(rememberScrollState()),
                            )
                        } else if ((verified ?: requests).isEmpty()) {
                            EmptyState(title = stringResource(R.string.live_caught_up), text = stringResource(R.string.live_empty_requests), modifier = content)
                        } else {
                            NeedsYouQueue(
                                requests = verified ?: requests,
                                threads = threads,
                                online = banner == null && verified != null,
                                commands = live.streams.commands,
                                onOpenThread = onOpenThread,
                                onOpenRequest = onOpenRequest,
                                modifier = content,
                            )
                        }
                    }
                    LiveTab.TERMINALS -> ListOrEmpty(
                        workspaces.filter { it.panes.isNotEmpty() },
                        stringResource(R.string.live_empty_terminals),
                        content,
                        footer = {
                            Notice(
                                NoticeIntent.INFO,
                                title = stringResource(R.string.terminal_control_title),
                                text = stringResource(R.string.terminal_control_hint),
                                icon = OxeIcons.Monitor,
                                modifier = Modifier.padding(vertical = OxeSpace.space3),
                            )
                        },
                    ) { WorkspacePanes(it, onOpenTerminal) }
                    LiveTab.TASKS -> Tasks(jobs, delegations, content, channels, onOpenChannel)
                    LiveTab.AGENTS -> {
                        val agents = remember(live) { AgentsViewModel(live) }
                        AgentsScreen(
                            agents, desktopName, content,
                            online = banner == null || !showWarning,
                            hasRequest = { id -> requests.any { it.requestId == id } },
                            hasPane = { id -> workspaces.any { workspace -> workspace.panes.any { it.id == id } } },
                        ) { target ->
                            when (target) {
                                // A request still pending opens on its own screen; one already gone opens its conversation.
                                is AgentTapTarget.Request -> requests.firstOrNull { it.requestId == target.requestId }?.let(onOpenRequest) ?: onOpenThread(target.threadId)
                                is AgentTapTarget.Row -> when (target.key.kind) {
                                    "thread" -> onOpenThread(target.key.id)
                                    "pane" -> workspaces.flatMap { it.panes }.firstOrNull { it.id == target.key.id }?.let(onOpenTerminal)
                                    else -> Unit
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LiveDrawerContent(
    desktopName: String,
    banner: String?,
    selectedTab: LiveTab,
    pendingCount: Int,
    recentThreads: List<RemoteThreadSummary>,
    drawerMenuExpanded: Boolean,
    onSelectTab: (LiveTab) -> Unit,
    onOpenThread: (String) -> Unit,
    onClose: () -> Unit,
    onSettings: () -> Unit,
    onMenuToggle: (Boolean) -> Unit,
    onEnterAddress: () -> Unit,
    onUnpair: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space3),
    ) {
        // Header: OxeMark + OXESpace + close icon button.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = OxeSpace.space2, bottom = OxeSpace.space2),
            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OxeMark()
            Text(
                "OXESpace",
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = Oxe.colors.textPrimary,
                maxLines = 1,
                modifier = Modifier.weight(1f),
            )
            OxeIconButton(
                icon = OxeIcons.Close,
                contentDescription = stringResource(R.string.home_cancel),
                onClick = onClose,
            )
        }

        // Navigation items for all 5 LiveTabs.
        Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5)) {
            for (item in LiveTab.entries) {
                val selected = item == selectedTab
                val shape = MobileLayout.group
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = DrawerItemHeight)
                        .clip(shape)
                        .background(if (selected) Oxe.colors.accentSoft else Color.Transparent)
                        .clickable(role = Role.Button) { onSelectTab(item) }
                        .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
                    horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        item.icon,
                        contentDescription = null,
                        tint = if (selected) Oxe.colors.textAccent else Oxe.colors.textSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        stringResource(item.label),
                        style = MaterialTheme.typography.bodyMedium.copy(
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        ),
                        color = if (selected) Oxe.colors.textPrimary else Oxe.colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (item == LiveTab.REQUESTS && pendingCount > 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(OxeRadius.full))
                                .background(Oxe.colors.attnBg)
                                .padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space0_5),
                        ) {
                            Text(
                                "$pendingCount",
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = Oxe.colors.attnFg,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }

        // One scrolling surface keeps every drawer action reachable in landscape.
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = OxeSpace.space4),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5),
        ) {
            if (recentThreads.isNotEmpty()) {
                androidx.compose.runtime.key("recent-header") {
                    Text(
                        stringResource(R.string.live_recent),
                        style = MaterialTheme.typography.labelMedium,
                        color = Oxe.colors.textMuted,
                        modifier = Modifier.padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space1),
                    )
                }
                recentThreads.forEach { thread ->
                    val state = threadAgentState(thread.status, thread.lastTurnStatus, thread.pendingRequests)
                    val dotColor = when (state) {
                        AgentState.NEEDS_YOU -> Oxe.colors.attn
                        AgentState.WORKING -> Oxe.colors.accent
                        AgentState.FAILED -> Oxe.colors.intentDangerSolid
                        else -> null
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = DrawerItemHeight)
                            .clip(RoundedCornerShape(OxeRadius.md))
                            .clickable(role = Role.Button) { onOpenThread(thread.id) }
                            .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
                        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            displaySafe(thread.title, 200),
                            style = MaterialTheme.typography.bodyMedium,
                            color = Oxe.colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (banner == null && dotColor != null) {
                            StatusDot(color = dotColor, size = 6.dp)
                        }
                    }
                }
            }
        }

        // Desktop actions stay reachable after the recent conversations.
        HorizontalDivider(color = Oxe.colors.borderSubtle)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = OxeSpace.space2),
            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Spacer(Modifier.width(OxeSpace.space1))
            StatusDot(color = if (banner == null) Oxe.colors.intentSuccessSolid else Oxe.colors.intentWarningSolid)
            Text(
                desktopName,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = Oxe.colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            OxeIconButton(
                icon = OxeIcons.Settings,
                contentDescription = stringResource(R.string.live_menu_settings),
                onClick = onSettings,
            )
            Box {
                OxeIconButton(
                    icon = ImageVector.vectorResource(R.drawable.ic_more),
                    contentDescription = stringResource(R.string.live_menu),
                    onClick = { onMenuToggle(true) },
                )
                DropdownMenu(expanded = drawerMenuExpanded, onDismissRequest = { onMenuToggle(false) }) {
                    DropdownMenuItem(text = { Text(stringResource(R.string.home_enter_address)) }, onClick = onEnterAddress)
                    DropdownMenuItem(text = { Text(stringResource(R.string.home_unpair)) }, onClick = onUnpair)
                }
            }
        }
    }
}

@Composable
private fun SetupLabel() {
    Text(
        stringResource(R.string.live_setup),
        style = MaterialTheme.typography.labelLarge,
        color = Oxe.colors.intentWarningFg,
    )
}

@Composable
private fun StatusDot(color: Color, modifier: Modifier = Modifier, size: Dp = 8.dp) {
    Canvas(modifier.size(size)) {
        drawCircle(color = color)
    }
}

private val LiveTab.label get() = when (this) {
    LiveTab.THREADS -> R.string.live_tabs_threads
    LiveTab.REQUESTS -> R.string.live_tabs_requests
    LiveTab.TERMINALS -> R.string.live_tabs_terminals
    LiveTab.TASKS -> R.string.live_tabs_tasks
    LiveTab.AGENTS -> R.string.live_tabs_agents
}

private val LiveTab.icon: ImageVector
    @Composable get() = when (this) {
        // CR-A42b-2 (#627 HANDOFF-MOBILE "Icons"): #606's OxeChat, OxeCode and Agora, the bell for Needs you.
        LiveTab.THREADS -> OxeIcons.OxeChat
        LiveTab.REQUESTS -> OxeIcons.Bell
        LiveTab.TERMINALS -> OxeIcons.OxeCode
        LiveTab.TASKS -> OxeIcons.Clock
        LiveTab.AGENTS -> AgentsTabIcon
    }

@Composable
private fun <T> ListOrEmpty(
    items: List<T>,
    empty: String,
    modifier: Modifier,
    listState: LazyListState = rememberLazyListState(),
    itemKey: ((T) -> Any)? = null,
    footer: (@Composable () -> Unit)? = null,
    row: @Composable (T) -> Unit,
) {
    if (items.isEmpty()) {
        EmptyState(title = stringResource(R.string.live_empty_title), text = empty, modifier = modifier)
        return
    }
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
        state = listState,
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5),
    ) {
        items(items, key = itemKey) { item ->
            row(item)
        }
        if (footer != null) item { footer() }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ThreadRow(thread: RemoteThreadSummary, workspaces: List<RemoteWorkspace>, requests: List<RemotePendingRequest>, online: Boolean, onOpen: (String) -> Unit) {
    val workspace = workspaces.firstOrNull { it.id == thread.workspaceId }
    val state = threadAgentState(thread.status, thread.lastTurnStatus, thread.pendingRequests)
    // 1.5.2 A8 (OXE-102 CA-2): floor 3 says what the conversation asks, only when it needs you.
    val asking = if (online && state == AgentState.NEEDS_YOU) requests.firstOrNull { it.threadId == thread.id } else null
    val enlarged = LocalDensity.current.fontScale > 1.3f
    OxeListRow(
        onClick = { onOpen(thread.id) },
        modifier = Modifier.padding(vertical = OxeSpace.space1),
    ) {
        if (!online) {
            if (!enlarged) ProviderAvatar(thread.provider, Modifier.padding(top = OxeSpace.space0_5), size = OxeSpace.space5)
        } else {
            StatusGlyph(state, Modifier.padding(top = OxeSpace.space1))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
            Row(horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2), verticalAlignment = Alignment.CenterVertically) {
                // Floor 1: the title (bodyMedium at 600) and, at its right, how long ago (labelSmall, mono, tabular figures).
                Text(
                    displaySafe(thread.title, 200),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = if (enlarged) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (!enlarged) Text(
                    shortAgeLabel(thread.updatedAt),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = OxeFonts.mono, fontFeatureSettings = "tnum"),
                    color = Oxe.colors.textMuted,
                    maxLines = 1,
                )
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                if (online) ProviderAvatar(thread.provider, size = 14.dp)
                val showActivity = online
                if (workspace != null) {
                    Text(displaySafe(workspace.name, 80), style = MaterialTheme.typography.labelMedium, color = Oxe.colors.textSecondary)
                }
                if (!showActivity && workspace == null) {
                    Text(providerName(displaySafe(thread.provider, 40)), style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textSecondary)
                } else if (showActivity) {
                    Text(threadStateLabel(state), style = MaterialTheme.typography.labelMedium, color = threadStateColor(state))
                }
                if (enlarged) Text(
                    shortAgeLabel(thread.updatedAt),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = OxeFonts.mono, fontFeatureSettings = "tnum"),
                    color = Oxe.colors.textSecondary,
                )
            }
            if (asking != null) {
                Text(requestTitle(asking), style = MaterialTheme.typography.labelMedium, color = Oxe.colors.attnFg)
            }
        }
    }
}

@Composable
private fun WorkspacePanes(workspace: RemoteWorkspace, onOpen: (RemotePane) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
        // CR-A42b-2 (T-P1.6): Terminals are grouped under their workspace's chip.
        WorkspaceChip(displaySafe(workspace.name, 80), workspace.color?.toInt(), Modifier.padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space2))
        for (pane in workspace.panes) {
            OxeListRow(onClick = { onOpen(pane) }, modifier = Modifier.padding(vertical = OxeSpace.space1)) {
                Icon(
                    OxeIcons.OxeCode,
                    contentDescription = null,
                    tint = Oxe.colors.textSecondary,
                    modifier = Modifier.padding(top = OxeSpace.space0_5).size(20.dp),
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
                    Text(displaySafe(pane.title, 200), style = MaterialTheme.typography.titleMedium)
                    pane.agent?.let { agent ->
                        Text(
                            stringResource(R.string.live_pane_agent, providerName(displaySafe(agent, 40)), agentStateLabel(pane.agentState ?: "unknown")),
                            style = MaterialTheme.typography.labelMedium,
                            color = Oxe.colors.textSecondary,
                        )
                    }
                    TerminalPermission(writable = pane.phoneWrite)
                }
            }
        }
    }
}

@Composable
private fun Tasks(
    jobs: List<RemoteJob>,
    delegations: List<RemoteDelegation>,
    modifier: Modifier,
    channels: List<RemoteChannel> = emptyList(),
    onOpenChannel: (RemoteChannel) -> Unit = {},
) {
    if (jobs.isEmpty() && delegations.isEmpty() && channels.isEmpty()) {
        EmptyState(title = stringResource(R.string.live_empty_title), text = stringResource(R.string.live_empty_tasks), modifier = modifier)
        return
    }
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
    ) {
        // Front C/D2: the desktop's channels first (only with the beta on there), each opening read-only.
        if (channels.isNotEmpty()) item { Section(stringResource(R.string.live_channels)) }
        items(channels, key = { "channel:" + it.id }) { channel ->
            ChannelRow(channel) { onOpenChannel(channel) }
        }
        if (jobs.isNotEmpty()) item { JobSummary(jobs) }
        items(jobs) { JobCard(it) }
        if (delegations.isNotEmpty()) item { Section(stringResource(R.string.live_delegations)) }
        items(delegations) { DelegationCard(it) }
    }
}

@Composable
private fun Section(title: String) {
    Text(title, style = MaterialTheme.typography.labelLarge, color = Oxe.colors.textSecondary, modifier = Modifier.padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space2))
}

/** Material 3's NavigationBar spaces its items by 8 dp; an icon-only tab keeps the 48 dp touch target. */
private val TabSpacing = 8.dp
private val IconOnlyTab = 48.dp

/** How the bottom bar lays out its labels: all of them, or only the open tab's in a wider slot ([openWeight]). */
private class TabBarFit(val compact: Boolean, val openWeight: Float)

/**
 * BRD-07 (OXE-69): measured, never by locale. When a label does not fit its equal share of [width] even at the 11 sp
 * floor (a large system font), only the open tab shows its label, and it gets the room its longest label needs while
 * the others keep at least an icon's width.
 */
@Composable
private fun tabBarFit(labels: List<String>, style: TextStyle, width: Dp): TabBarFit {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(labels, style, width, density) {
        val count = labels.size
        val slot = (width - TabSpacing * (count - 1)) / count
        fun widthAt(label: String, size: TextUnit) = with(density) {
            measurer.measure(label, style.copy(fontSize = size), maxLines = 1, softWrap = false).size.width.toDp()
        }
        if (labels.all { widthAt(it, OxeType.text2xs) <= slot }) return@remember TabBarFit(compact = false, openWeight = 1f)
        val room = width - TabSpacing * (count - 1)
        val longest = labels.maxOf { widthAt(it, style.fontSize) }
        val open = minOf(longest + TabSpacing * 2, room - IconOnlyTab * (count - 1))
        val others = (room - open) / (count - 1)
        TabBarFit(compact = true, openWeight = maxOf(1f, open / others))
    }
}
