package com.oxespace.mobile.ui.live

import android.content.ClipData
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.snapshotFlow
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.AnswerBlock
import com.oxespace.mobile.approval.AnswerOutcome
import com.oxespace.mobile.approval.BiometricApprovalGate
import com.oxespace.mobile.approval.Gated
import com.oxespace.mobile.approval.RequestResponder
import com.oxespace.mobile.ui.components.GateCard
import com.oxespace.mobile.ui.components.OxeCard
import com.oxespace.mobile.ui.components.NowBanner
import com.oxespace.mobile.ui.components.ProviderAvatar
import com.oxespace.mobile.ui.components.StepsSummary
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.approval.PresenceReason
import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.RemoteLimits
import com.oxespace.mobile.protocol.RemotePendingRequest
import com.oxespace.mobile.protocol.RemoteTextLimits
import com.oxespace.mobile.protocol.RemoteThreadHistoryArgs
import com.oxespace.mobile.protocol.RemoteThreadInterruptArgs
import com.oxespace.mobile.protocol.RemoteThreadItem
import com.oxespace.mobile.protocol.RemoteThreadSendArgs
import com.oxespace.mobile.protocol.RemoteThreadSteerArgs
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.protocol.displaySafeBlock
import com.oxespace.mobile.protocol.showHidden
import com.oxespace.mobile.protocol.live.CommandApi
import com.oxespace.mobile.protocol.live.CommandResult
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.SecureScreen
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.OxeButton
import com.oxespace.mobile.ui.components.OxeButtonKind
import com.oxespace.mobile.ui.components.OxeActionSheet
import com.oxespace.mobile.ui.components.OxeComposerField
import com.oxespace.mobile.ui.components.OxeConfirmDialog
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.components.OxeIconButtonVariant
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * One conversation, in Obsidian Minimal (docs/design/mobile-conversation.md): the person's prompts as sunken blocks, the
 * agent's prose as plain text, steps as rows, the turn's final message as its one card, the running state live, the
 * waiting request docked above a one-button composer.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ThreadScreen(
    threadId: String,
    watched: Watched<ThreadTimeline>,
    commands: CommandApi,
    presence: PresenceGate,
    connected: Boolean,
    /** The conversation's name from the lists, shown while the stream loads (never "Carregando…"). */
    knownTitle: String? = null,
    /** The requests waiting in this conversation, from the desktop's pending list. */
    pending: List<RemotePendingRequest> = emptyList(),
    onOpenRequest: (requestId: String) -> Unit = {},
    /** Before this the previous screen stays (motion.md); screenshots pass 0. */
    skeletonAfterMs: Long = SKELETON_DELAY_MS,
    positions: ReaderPositions? = null,
    onBack: () -> Unit,
) {
    // SECURITY #236: the conversation shows each tool's command and output in full, so it keeps out of Recents too.
    SecureScreen()
    val tick by watched.changes.collectAsStateWithLifecycle()
    // Front D4: a saved copy is on screen until the desktop's own snapshot replaces it.
    val cachedAt = remember(tick) { watched.cachedAt }
    val timeline = watched.store
    val header = timeline.header
    val entries = remember(tick) { timeline.items }
    val running = header?.status == "running"
    // The desktop's elapsed times are as of this update; the phone counts on from when it arrived.
    val readClock = LocalClock.current
    val receivedAt = remember(tick) { readClock() }
    var openTurns by rememberSaveable(threadId) { mutableStateOf(setOf<String>()) }
    val rows = remember(tick, openTurns, running) { timelineRows(entries.map { it.item }, running, openTurns) }
    // Created already on the last item once the conversation is loaded, so even the first frame shows the end. A list
    // created at the top and scrolled afterwards flashed the oldest messages first.
    val itemCount = rows.size + (if (timeline.hasMore && entries.isNotEmpty()) 1 else 0) + (if (timeline.skipped > 0) 1 else 0)
    val anchor = remember(threadId, watched.loaded, positions) {
        if (watched.loaded) positions?.get(threadId) else null
    }
    val restored = remember(threadId, watched.loaded, anchor) {
        anchor?.let { saved ->
            rows.indexOfFirst { it.key == saved.key }.takeIf { it >= 0 }?.let { it + itemCount - rows.size }
        }
    }
    val list = remember(threadId, watched.loaded, restored) {
        LazyListState(restored ?: (itemCount - 1).coerceAtLeast(0), if (restored != null) anchor?.offset ?: 0 else 0)
    }
    val scope = rememberCoroutineScope()
    var loadingOlder by remember { mutableStateOf(false) }
    var stopping by rememberSaveable { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<Int?>(null) }
    // CR-A42b-2 (M4): Deny on a gate card answers through the same biometric gate as the Request screen (MOB-1-1).
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val responder = remember(context, commands) { RequestResponder(BiometricApprovalGate(context), commands::respondRequest) }
    var denying by remember { mutableStateOf(false) }
    fun deny(request: RemotePendingRequest) {
        if (!connected || denying || request !in pending) return
        denying = true
        scope.launch {
            message = when (val outcome = responder.answer(request, "decline", null, null)) {
                is AnswerOutcome.Blocked -> when (outcome.reason) {
                    AnswerBlock.NOT_CONFIRMED -> R.string.request_not_confirmed
                    AnswerBlock.IN_FLIGHT -> message
                    AnswerBlock.ALREADY_ANSWERED -> R.string.request_refused_not_pending
                    else -> R.string.request_refused_other
                }
                is AnswerOutcome.Sent -> answerMessage(outcome.result)
            }
            denying = false
        }
    }
    // A conversation opens at its latest message and follows new ones (T100). In 1.4.2 it opened at the top and
    // followed only from near the bottom. Scrolling up to read stops following; "Latest" or scrolling back down
    // starts it again. Pinned until the person scrolls, so a late snapshot or a growing reply still lands at the end.
    var follow by remember(list) { mutableStateOf(restored == null) }
    if (positions != null && watched.loaded) {
        DisposableEffect(list, positions) {
            onDispose {
                val visible = list.layoutInfo.visibleItemsInfo.firstOrNull { it.index == list.firstVisibleItemIndex }
                positions.leave(threadId, if (follow) null else visible?.key as? String, list.firstVisibleItemScrollOffset)
            }
        }
    }
    LaunchedEffect(list) {
        // The first measurement can precede the bottom bar and system insets. Only
        // a completed scroll changes the reader's intent to follow the tail.
        var previousIndex = list.firstVisibleItemIndex
        var previousOffset = list.firstVisibleItemScrollOffset
        var previousHeight = list.layoutInfo.viewportEndOffset
        var moving = false
        snapshotFlow {
            Triple(list.isScrollInProgress, list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        }.collect { (scrolling, index, offset) ->
            // Accessibility and direct scroll-to-index actions may complete within
            // a frame. In that case there is no observable "scrolling" sample.
            val height = list.layoutInfo.viewportEndOffset
            val backward = index < previousIndex || (index == previousIndex && offset < previousOffset)
            if (list.layoutInfo.totalItemsCount > 0 && !scrolling &&
                (moving || (previousHeight == height && backward) || !list.canScrollForward)
            ) {
                follow = !list.canScrollForward
            }
            moving = scrolling
            previousIndex = index
            previousOffset = offset
            previousHeight = height
        }
    }
    val tail = rows.lastOrNull()
    val beforeTail = rows.getOrNull(rows.lastIndex - 1)
    var delivery by remember(threadId) { mutableStateOf<Delivery?>(null) }
    val latest = entries.lastOrNull()
    val advanced = latest?.seq != delivery?.after
    val echoed = advanced && (latest?.item as? RemoteThreadItem.Message)?.role == "user"
    // A running header can arrive before the first item of a new turn.
    val feedback = delivery?.takeIf { connected && tail !is TimelineRow.Running && (!advanced || echoed) }
    LaunchedEffect(delivery, feedback != null) {
        if (feedback == null) delivery = null
        else if (feedback.confirmed && !feedback.delayed) {
            // The desktop accepted the message. Stop animating without retracting
            // it or implying that the agent has begun work.
            delay(12_000)
            if (delivery === feedback) delivery = feedback.copy(delayed = true)
        }
    }
    LaunchedEffect(list, rows.size, tail, beforeTail, feedback) {
        if (follow && (tail != null || feedback != null) && !list.isScrollInProgress) {
            list.scrollToItem(list.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1)
        }
        // Keep a message visible when the composer settles. Resizing alone must
        // not scroll past a tool or a request just to expose a progress footer.
        if (tail is TimelineRow.Answer || tail is TimelineRow.Prose || tail is TimelineRow.Prompt ||
            feedback != null || (tail is TimelineRow.Running && beforeTail is TimelineRow.Prose)
        ) {
            snapshotFlow { list.layoutInfo.let { it.viewportEndOffset to it.totalItemsCount } }
                .collect { (end, count) ->
                    if (follow && end > 0 && count > 0 && list.canScrollForward && !list.isScrollInProgress) {
                        list.scrollToItem(count - 1)
                    }
                }
        }
    }
    if (stopping) {
        StopTurnDialog(
            title = displaySafe(header?.title ?: knownTitle.orEmpty(), TITLE_MAX),
            onConfirm = {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                stopping = false
                scope.launch { message = commandMessage(commands.interrupt(RemoteThreadInterruptArgs(threadId))) }
            },
            onDismiss = { stopping = false },
        )
    }
    val title = (header?.title ?: knownTitle)?.let { displaySafe(it, TITLE_MAX) }
    val window = LocalWindowInfo.current.containerSize
    val landscapeEditor = window.width > window.height && WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Scaffold(
        containerColor = Oxe.colors.surfaceCanvas,
        topBar = {
            Column {
            if (!landscapeEditor) TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Oxe.colors.surfaceRaised),
                title = {
                    Box {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(OxeRadius.full))
                                .combinedClickable(
                                    role = Role.Button,
                                    onLongClickLabel = stringResource(R.string.live_session_details),
                                    onLongClick = {
                                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                        menu = true
                                    },
                                    onClick = { menu = true },
                                )
                                .heightIn(min = 48.dp)
                                .padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space1),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
                        ) {
                            Text(
                                title.orEmpty(),
                                style = MaterialTheme.typography.titleMedium,
                                maxLines = if (LocalDensity.current.fontScale > 1.3f) 1 else 2,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false).semantics { heading() },
                            )
                        }
                        DropdownMenu(
                            expanded = menu,
                            onDismissRequest = { menu = false },
                            containerColor = Oxe.colors.surfaceOverlay,
                            shape = RoundedCornerShape(OxeRadius.xl),
                        ) {
                            title?.let { fullTitle ->
                                Text(fullTitle, Modifier.padding(MobileLayout.gutter), style = MaterialTheme.typography.titleMedium)
                            }

                            header?.let {
                                Box(Modifier.padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2)) {
                                    StateLine(it.status, it.updatedAt, it.provider, turnClockOf(it, receivedAt))
                                }
                            }
                            if (running) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.thread_stop_turn), color = Oxe.colors.intentDangerFg) },
                                    enabled = connected,
                                    onClick = { menu = false; stopping = true },
                                )
                            }
                        }
                    }
                },
                navigationIcon = {
                    OxeIconButton(
                        icon = ImageVector.vectorResource(R.drawable.ic_back),
                        contentDescription = stringResource(R.string.live_back),
                        onClick = onBack,
                    )
                },
                actions = {
                    OxeIconButton(
                        icon = ImageVector.vectorResource(R.drawable.ic_more),
                        contentDescription = stringResource(R.string.live_menu),
                        onClick = { menu = true },
                    )
                },
            )
            // CR-A42b-2 (M4): the now line under the app bar while the conversation waits on the person.
            pending.firstOrNull()?.let { waiting ->
                NowBanner(
                    lead = stringResource(R.string.thread_state_needs_you),
                    text = requestTitle(waiting) +
                        (if (pending.size > 1) " " + pluralStringResource(R.plurals.thread_more_requests, pending.size - 1, pending.size - 1) else ""),
                    review = stringResource(R.string.thread_review),
                    onReview = { onOpenRequest(waiting.requestId) },
                )
            }
            }
        },
        bottomBar = {
            Column(Modifier.background(Oxe.colors.surfaceCanvas).navigationBarsPadding().imePadding().padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2), verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                message?.let { Notice(NoticeIntent.WARNING, title = stringResource(it), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
                cachedAt?.let { savedAt ->
                    val time = android.text.format.DateFormat.getTimeFormat(context).format(java.util.Date(savedAt))
                    Notice(NoticeIntent.INFO, title = stringResource(R.string.thread_offline_copy, time), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                }
                if (!connected && cachedAt == null) {
                    Text(
                        stringResource(R.string.thread_offline_draft),
                        style = MaterialTheme.typography.bodySmall,
                        color = Oxe.colors.textSecondary,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
                header?.let { QueuedPreview(it.queuedPreview, it.queued) }
                Composer(
                    threadId = threadId,
                    destination = title,
                    running = running,
                    canSteer = header?.canSteer == true,
                    connected = connected,
                    enabled = watched.loaded,
                    commands = commands,
                    presence = presence,
                    latestItem = latest?.seq,
                    onDelivery = { update ->
                        delivery = update
                        if (update != null && !update.confirmed) follow = true
                    },
                    onStop = { stopping = true },
                )
            }
        },
    ) { padding ->
        if (!watched.loaded && cachedAt == null) {
            ConversationSkeleton(Modifier.padding(padding), skeletonAfterMs)
            return@Scaffold
        }
        Box(Modifier.fillMaxSize().padding(padding)) {
        LazyColumn(
            Modifier.fillMaxSize(),
            state = list,
            contentPadding = PaddingValues(horizontal = MobileLayout.gutter, vertical = OxeSpace.space3),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
        ) {
            if (timeline.hasMore && entries.isNotEmpty()) {
                item(key = "older") {
                    OxeButton(
                        text = stringResource(R.string.thread_load_older),
                        enabled = !loadingOlder,
                        kind = OxeButtonKind.GHOST,
                        onClick = {
                            loadingOlder = true
                            scope.launch {
                                val result = commands.history(RemoteThreadHistoryArgs(threadId, entries.first().seq))
                                if (result is CommandResult.Done) result.result?.let { page -> watched.update { it.prepend(page) } }
                                loadingOlder = false
                            }
                        },
                    )
                }
            }
            if (timeline.skipped > 0) {
                item(key = "skipped") { Text(pluralStringResource(R.plurals.thread_unknown_items, timeline.skipped, timeline.skipped), style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textMuted) }
            }
            items(rows, key = { it.key }, contentType = { it::class }) { row ->
                when (row) {
                    is TimelineRow.Prompt -> PromptBlock(row.text, row.truncated)
                    // OXE-385: the agent's prose is selectable, as on the desktop.
                    is TimelineRow.Prose -> AgentReply(header?.provider) { SelectionContainer { MarkdownText(displaySafeBlock(row.text, RemoteTextLimits.ITEM_TEXT), truncated = row.truncated) } }
                    is TimelineRow.Answer -> AnswerCard(header?.provider, row.text, row.truncated)
                    is TimelineRow.Step -> StepRow(row.tool)
                    is TimelineRow.StepGroup -> StepGroupRow(row.tools)
                    is TimelineRow.Plan -> PlanBlock(row.plan)
                    is TimelineRow.RequestMarker -> {
                        val waiting = pending.firstOrNull { row.request.state == "pending" && it.requestId == row.request.requestId }
                        if (waiting == null) RequestMarker(row.request) else {
                            // A truncated or desktop-only request has no Deny here: Review explains why (A44).
                            val canDeny = waiting.answerable && requestActions(waiting, elapsedMs = Long.MAX_VALUE).any { it.decision == "decline" && it.enabled }
                            GateCard(
                                title = requestTitle(waiting),
                                where = waiting.cwd?.takeIf { it.isNotBlank() && it != "." }?.let { showHidden(it) },
                                deny = stringResource(R.string.request_decision_decline),
                                review = stringResource(R.string.thread_review),
                                denyEnabled = connected && !denying,
                                onDeny = if (canDeny) ({ deny(waiting) }) else null,
                                onReview = { onOpenRequest(waiting.requestId) },
                                risk = { waiting.risk?.let { RiskChip(riskLevel(it)) } },
                            )
                        }
                    }
                    is TimelineRow.TurnBar -> TurnBar(row) { openTurns = if (row.open) openTurns - row.turnId else openTurns + row.turnId }
                    is TimelineRow.Running -> RunningRows(row, beforeTail is TimelineRow.Prose)
                    is TimelineRow.Subagents -> Text("${toolStateLabel(row.item.state)} · ${row.item.agents}", style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textSecondary)
                }
            }
            if (feedback != null) {
                item(key = "local-delivery") {
                    Column(verticalArrangement = Arrangement.spacedBy(MobileLayout.block)) {
                        if (!advanced) PromptBlock(feedback.text, truncated = false)
                        val status = when {
                            running -> R.string.thread_analyzing
                            feedback.delayed -> R.string.composer_received
                            feedback.confirmed -> R.string.composer_waiting
                            else -> R.string.composer_sending
                        }
                        DeliveryLine(stringResource(status), receipt = feedback.delayed && !running)
                    }
                }
            }
        }
        // Scrolled up while the conversation goes on: one tap back to the newest message, as on the desktop.
        if (!follow && list.canScrollForward) {
            LatestChip(Modifier.align(Alignment.BottomCenter).padding(bottom = OxeSpace.space3)) {
                follow = true
                scope.launch { list.animateScrollToItem(list.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1) }
            }
        }
        }
    }
}

/** Floating circular scroll-to-bottom button (↓): back to the newest message. */
@Composable
internal fun LatestChip(modifier: Modifier = Modifier, onClick: () -> Unit) {
    val label = stringResource(R.string.thread_latest)
    Box(
        modifier = modifier
            .size(48.dp)
            .clickable(role = Role.Button, onClickLabel = label, onClick = onClick)
            .clearAndSetSemantics {
                role = Role.Button
                contentDescription = label
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(38.dp)
                .background(Oxe.colors.surfaceOverlay, CircleShape)
                .border(1.dp, Oxe.colors.borderSubtle.copy(alpha = 0.55f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = ImageVector.vectorResource(R.drawable.ic_send),
                contentDescription = null,
                tint = Oxe.colors.textPrimary,
                modifier = Modifier.size(18.dp).rotate(180f),
            )
        }
    }
}

// ---- app bar ---------------------------------------------------------------------------------------------------------

/**
 * Compact metadata line under the title: pulsing dot, state word, then either the live turn timer ("1m 12s") or
 * relative age ("há 2 min"), then the provider name — keeping the app bar to at most 2 crisp lines.
 */
@Composable
private fun StateLine(status: String, updatedAt: Long, provider: String, clock: TurnClock? = null) {
    val (word, color) = threadState(status)
    val read = LocalClock.current
    var now by remember(clock) { mutableLongStateOf(read()) }
    if (clock != null) {
        LaunchedEffect(clock, read) { while (true) { delay(TIMER_TICK_MS); now = read() } }
    }
    val quiet = clock?.let { quietFor(it, now)?.takeIf { ms -> ms >= QUIET_HINT_AFTER_MS } }
    val timing = if (clock != null) formatTurnElapsed(turnElapsed(clock, now)) else ageLabel(updatedAt)
    val quietText = quiet?.let { stringResource(R.string.thread_extras_quiet, shortDuration(it)) }
    val stateWord = stringResource(word)
    val providerText = providerName(displaySafe(provider, PROVIDER_MAX))
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        StateDot(color, pulsing = status == "running")
        Text(
            buildAnnotatedString {
                withStyle(SpanStyle(color = Oxe.colors.textPrimary, fontWeight = FontWeight.Medium)) { append(stateWord) }
                withStyle(SpanStyle(color = Oxe.colors.textMuted)) { append(" · $timing · $providerText") }
                if (quietText != null) {
                    withStyle(SpanStyle(color = Oxe.colors.intentWarningFg)) { append(" · $quietText") }
                }
            },
            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = if (quietText != null) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier,
        )
    }
}

private fun formatTurnElapsed(ms: Long): String {
    val totalSeconds = (ms / 1000).coerceAtLeast(0)
    val hours = totalSeconds / 3600
    val minutes = (totalSeconds % 3600) / 60
    val seconds = totalSeconds % 60
    return when {
        hours > 0 -> "${hours}h ${minutes.toString().padStart(2, '0')}m"
        minutes > 0 -> "${minutes}m ${seconds.toString().padStart(2, '0')}s"
        else -> "${seconds}s"
    }
}

@Composable
private fun threadState(status: String): Pair<Int, Color> = with(Oxe.colors) {
    when (status) {
        "running" -> R.string.thread_state_working to accent
        "approval" -> R.string.thread_state_needs_you to intentWarningFg
        "failed" -> R.string.thread_state_failed to intentDangerFg
        "interrupted" -> R.string.thread_state_stopped to textMuted
        else -> R.string.thread_state_idle to textMuted
    }
}

/** 8 dp; pulses with the desktop's `oxe-pulse` while working, and stands still with reduced motion. */
@Composable
private fun StateDot(color: Color, pulsing: Boolean) {
    val pulse = Oxe.motion.durationPulse
    val alpha = if (pulsing && pulse > 0) {
        val transition = rememberInfiniteTransition(label = "pulse")
        transition.animateFloat(1f, 0.45f, infiniteRepeatable(tween(pulse / 2), RepeatMode.Reverse), label = "alpha").value
    } else {
        1f
    }
    Box(Modifier.size(8.dp).alpha(alpha).background(color, CircleShape))
}

// ---- timeline rows ---------------------------------------------------------------------------------------------------

/** The person's prompt: a right-aligned bubble; TalkBack hears "Você: …". */
@Composable
private fun PromptBlock(text: String, truncated: Boolean) {
    val shown = displaySafeBlock(text, RemoteTextLimits.ITEM_TEXT)
    val notice = if (truncated) stringResource(R.string.thread_truncated) else null
    val spoken = listOfNotNull(stringResource(R.string.thread_you_said, shown), notice).joinToString(". ")
    val shape = MobileLayout.prompt
    Box(Modifier.fillMaxWidth().padding(start = if (LocalDensity.current.fontScale > 1.3f) MobileLayout.inset else OxeSpace.space8), contentAlignment = Alignment.CenterEnd) {
        Column(
            Modifier.widthIn(max = 300.dp)
                .background(Oxe.colors.accentSoft, shape)
                .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3)
                .clearAndSetSemantics { contentDescription = spoken },
        ) {
            Text(
                shown,
                style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Normal),
                color = Oxe.colors.textPrimary,
            )
            if (notice != null) Text(notice, style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textSecondary)
        }
    }
}

/** 1.5.2 A9 v3 (CR-F3-6): each agent reply under its author line, the provider's 18 dp avatar and its name. */
@Composable
private fun AgentReply(provider: String?, action: @Composable (() -> Unit)? = null, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
        if (provider != null || action != null) {
            // Keep the text on the same baseline when streaming ends and Copy becomes available.
            Row(
                Modifier.fillMaxWidth().heightIn(min = MobileLayout.target),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
            ) {
                if (provider != null) {
                    Box(Modifier.clearAndSetSemantics {}) { ProviderAvatar(provider) }
                    Text(
                        providerName(displaySafe(provider, PROVIDER_MAX)),
                        style = MaterialTheme.typography.titleSmall,
                        color = Oxe.colors.textPrimary,
                        modifier = Modifier.weight(1f),
                    )
                } else Spacer(Modifier.weight(1f))
                action?.invoke()
            }
        }
        content()
    }
}

/** Editorial assistant prose: rendered directly on the canvas, selectable Markdown with a quiet Copy action row. */
@Composable
private fun AnswerCard(provider: String?, text: String, truncated: Boolean) {
    val shown = displaySafeBlock(text, RemoteTextLimits.ITEM_TEXT)
    val clipboard = LocalClipboard.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    var copied by remember(shown) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(COPIED_MS); copied = false } }
    val copyLabel = stringResource(if (copied) R.string.thread_copied else R.string.thread_copy)
    AgentReply(provider, action = {
        OxeIconButton(
            icon = if (copied) OxeIcons.Check else OxeIcons.Copy,
            contentDescription = copyLabel,
            subtle = true,
            variant = if (copied) OxeIconButtonVariant.Accent else OxeIconButtonVariant.Default,
            onClick = {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("answer", shown))) }
                copied = true
            },
        )
    }) {
        SelectionContainer { MarkdownText(shown, truncated = truncated) }
    }
}

/** Consecutive steps in one row ("Leu 3 arquivos · executou 2 comandos"); opens to the individual rows. */
@Composable
private fun StepGroupRow(tools: List<RemoteThreadItem.Tool>) {
    var open by rememberSaveable(tools.first().id) { mutableStateOf(false) }
    val parts = groupCounts(tools).map { (kind, n) -> pluralStringResource(groupRes(kind), n, n) }
    val summary = parts.joinToString(" · ").replaceFirstChar { it.titlecase() }
    val failed = tools.any { it.state == "failed" }
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
        // CR-A42b-2 (M4): the turn's steps folded into the StepsSummary chip.
        StepsSummary(
            summary = pluralStringResource(R.plurals.thread_steps, tools.size, tools.size) + " · " + summary,
            failed = failed,
            open = open,
            onToggle = { open = !open },
            glyph = { StepIcon(if (failed) "failed" else "completed") },
            trailing = { Chevron(open) },
        )
        if (open) tools.forEach { StepRow(it, indent = true) }
    }
}

// StepRow, StepIcon, Spinner and Chevron live in ToolCard.kt (A12).

/** The plan: one raised block, "Plano · 1 de 3", done steps muted and struck through, the current one at 600. */
@Composable
private fun PlanBlock(plan: RemoteThreadItem.Plan) {
    val done = plan.steps.count { it.status == "completed" }
    OxeCard {
        Text(stringResource(R.string.thread_plan_progress, done, plan.steps.size), style = MaterialTheme.typography.titleSmall, color = Oxe.colors.textSecondary, modifier = Modifier.semantics { heading() })
        HorizontalDivider(color = Oxe.colors.borderSubtle)
        for (step in plan.steps) {
            val label = displaySafe(step.label, TARGET_MAX)
            when (step.status) {
                "completed" -> Text(label, style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textMuted, textDecoration = TextDecoration.LineThrough)
                "inProgress" -> Text(label, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
                else -> Text(label, style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textSecondary)
            }
        }
    }
}

/** Where a request happened: a small pill; the request itself waits in the bar above the composer. */
@Composable
private fun RequestMarker(request: RemoteThreadItem.Request) {
    val waiting = request.state == "pending"
    val text = stringResource(
        when (request.state) {
            "pending" -> R.string.thread_marker_pending
            "resolved" -> R.string.thread_marker_resolved
            "cancelled" -> R.string.thread_marker_cancelled
            else -> R.string.thread_marker_expired
        },
    )
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Text(
            text,
            style = MaterialTheme.typography.labelMedium,
            color = if (waiting) Oxe.colors.intentWarningFg else Oxe.colors.textMuted,
            modifier = Modifier.background(if (waiting) Oxe.colors.intentWarningBg else Oxe.colors.surfaceSunken, RoundedCornerShape(OxeRadius.full)).padding(horizontal = OxeSpace.space3, vertical = 3.dp),
        )
    }
}

/** A finished turn's bar: "Trabalhou · 7 passos" (the time joins it when C5 sends it); opens that turn's steps. */
@Composable
private fun TurnBar(row: TimelineRow.TurnBar, onToggle: () -> Unit) {
    val steps = pluralStringResource(R.plurals.thread_steps, row.steps, row.steps)
    val label = stringResource(
        when (row.status) {
            "failed" -> R.string.thread_turn_failed
            "interrupted" -> R.string.thread_turn_interrupted
            else -> R.string.thread_turn_completed
        },
        steps,
    )
    val state = stringResource(if (row.open) R.string.thread_step_expanded else R.string.thread_step_collapsed)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onToggle)
            .semantics { stateDescription = state },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textMuted, modifier = Modifier.weight(1f))
        Chevron(row.open)
    }
}

/** While the agent works: the live row (what is happening now), then the turn's bar with its step count. */
@Composable
private fun RunningRows(row: TimelineRow.Running, replying: Boolean) {
    val now = row.current?.let { tool ->
        val kind = stepKind(tool.name)
        stringResource(doingRes(kind), displaySafe(if (kind == StepKind.OTHER) tool.name else tool.detail, TARGET_MAX))
    } ?: stringResource(if (replying) R.string.composer_replying else R.string.thread_analyzing)
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
        DeliveryLine(now)
        if (row.steps > 0) Text(
            stringResource(R.string.thread_turn_working, pluralStringResource(R.plurals.thread_steps, row.steps, row.steps)),
            style = MaterialTheme.typography.bodySmall,
            color = Oxe.colors.textMuted,
        )
    }
}

// ---- the request bar and the composer --------------------------------------------------------------------------------

/**
 * One raised container with the field and one trailing button (§5): Enviar when idle; while the agent works, Parar
 * (a square) with an empty field and Orientar (or Enviar, queued) once text is typed. A message keeps its clientId
 * while its fate is unknown, so sending it again after a silent drop can't make it arrive twice; after a refusal the
 * next try is a new message. The text stays until it's sent.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Composer(
    threadId: String,
    destination: String?,
    running: Boolean,
    canSteer: Boolean,
    connected: Boolean,
    enabled: Boolean,
    commands: CommandApi,
    presence: PresenceGate,
    /** The newest timeline item; the line under a message sent while working stays until it changes. */
    latestItem: Long?,
    onDelivery: (Delivery?) -> Unit,
    onStop: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val clipboard = LocalClipboard.current
    val context = LocalContext.current
    val mode = composerMode(running, canSteer)
    var text by rememberSaveable(threadId) { mutableStateOf("") }
    var showQuickActions by remember(threadId) { mutableStateOf(false) }
    var sentWhileWorking by remember(threadId) { mutableStateOf<SentWhileWorking?>(null) }
    LaunchedEffect(latestItem) { if (sentWhileWorking?.latestItem != latestItem) sentWhileWorking = null }
    var clientId by rememberSaveable(threadId) { mutableStateOf(UUID.randomUUID().toString()) }
    val focus = LocalFocusManager.current
    var busy by remember(threadId) { mutableStateOf(false) }
    var sendingToQueue by remember(threadId) { mutableStateOf(false) }
    var staged by remember(threadId) { mutableStateOf(false) }
    var revision by remember(threadId) { mutableStateOf(0L) }
    var previous by remember(threadId) { mutableStateOf<String?>(null) }
    var message by rememberSaveable(threadId) { mutableStateOf<Int?>(null) }
    var unsentText by rememberSaveable(threadId) { mutableStateOf<String?>(null) }
    var unsentSteer by rememberSaveable(threadId) { mutableStateOf(false) }
    val unsent = unsentText?.let { Outgoing(it, unsentSteer) }
    val steer = ComposerControl.STEER in mode.controls

    // Reconnection refreshes the view. Only a tap can send or retry with the same clientId.
    suspend fun send(outgoing: Outgoing) {
        if (!connected || !enabled || busy || text != outgoing.text || text.isBlank()) return
        busy = true
        val originalRevision = revision
        val id = clientId
        val echo = if (running) null else Delivery(outgoing.text, latestItem)
        try {
            val gated = presence.run(PresenceReason.SEND, true) {
                if (revision == originalRevision) focus.clearFocus()
                sendingToQueue = running
                staged = revision == originalRevision
                message = null
                previous = null
                onDelivery(echo)
                if (outgoing.steer) commands.steer(RemoteThreadSteerArgs(threadId, outgoing.text, id))
                else commands.send(RemoteThreadSendArgs(threadId, outgoing.text, id))
            }
            when (gated) {
                is Gated.Blocked -> message = presenceMessage(gated.reason)
                is Gated.Done -> {
                    val result = gated.value
                    message = when {
                        outgoing.steer -> steerMessage(result)
                        result is CommandResult.Refused && result.code == RemoteErrorCode.FORBIDDEN ->
                            R.string.composer_declined
                        else -> commandMessage(result)
                    }
                    onDelivery(if (result is CommandResult.Done) echo?.copy(confirmed = true) else null)
                    if (result is CommandResult.Done && running) {
                        val line = if (outgoing.steer) R.string.composer_read_after_step else R.string.composer_queued_line
                        sentWhileWorking = SentWhileWorking(outgoing.text, line, latestItem)
                    }
                    if (revision == originalRevision) {
                        unsentText = unsentAfter(result, outgoing)?.text
                        unsentSteer = outgoing.steer
                        if (!keepsText(result)) text = ""
                        clientId = clientIdAfter(result, id) { UUID.randomUUID().toString() }
                    } else {
                        // Neither a late ack nor a reconnect owns the next draft.
                        if (keepsText(result)) previous = outgoing.text
                        unsentText = null
                        clientId = UUID.randomUUID().toString()
                    }
                }
            }
        } finally {
            staged = false
            sendingToQueue = false
            busy = false
        }
    }

    val draft = if (staged) "" else text
    val typed = draft.isNotBlank()
    fun updateComposerText(next: String) {
        if (next == (if (staged) "" else text)) return
        revision++
        staged = false
        text = next.take(RemoteLimits.MAX_TEXT_LENGTH)
        if (previous == null) message = null
        // An edit of an unsent message is a new message: it never goes by itself, and it gets its own clientId.
        if (unsentText != null && text != unsentText) {
            unsentText = null
            clientId = UUID.randomUUID().toString()
        }
    }
    if (showQuickActions) {
        val close = { showQuickActions = false }
        OxeActionSheet(onDismiss = close) {
            ComposerActions(
                onDismiss = close,
                onPaste = {
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    close()
                    scope.launch {
                        val pasted = clipboard.getClipEntry()?.clipData
                            ?.takeIf { it.itemCount > 0 }
                            ?.getItemAt(0)
                            ?.coerceToText(context)
                            ?.toString()
                        if (!pasted.isNullOrEmpty()) updateComposerText(text + pasted)
                    }
                },
                onCommand = { shortcut ->
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    updateComposerText(shortcut.insertInto(text))
                    close()
                },
            )
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
        message?.let { Notice(NoticeIntent.WARNING, title = stringResource(it), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        previous?.let {
            SelectionContainer {
                Text(displaySafeBlock(it, RemoteTextLimits.ITEM_TEXT), maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        if (busy && sendingToQueue) DeliveryLine(stringResource(R.string.composer_sending))
        sentWhileWorking?.let { sent ->
            Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }) {
                Text(displaySafe(sent.text, TARGET_MAX), style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(stringResource(sent.line), style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textMuted)
            }
        }
        val stops = ComposerControl.STOP in mode.controls
        val enlarged = LocalDensity.current.fontScale > 1.3f
        val width = LocalWindowInfo.current.containerSize.width
        val landscape = width > LocalWindowInfo.current.containerSize.height
        val compact = landscape || enlarged || width < with(LocalDensity.current) { 356.dp.roundToPx() }
        // CR-F10-10 (SPEC A47): while the agent works and can be steered, the field says how the message is read.
        val placeholder = stringResource(
            when {
                mode.queuedPlaceholder -> R.string.composer_queued_placeholder
                ComposerControl.STEER in mode.controls -> R.string.composer_steer_placeholder
                else -> R.string.composer_placeholder
            },
        )
        OxeComposerField(
            value = draft,
            inlineStop = stops && typed,
            onValueChange = ::updateComposerText,
            enabled = enabled,
            maxLines = if (landscape) 2 else if (enlarged) 3 else 5,
            label = placeholder,
            hint = when {
                enlarged && mode.queuedPlaceholder -> stringResource(R.string.composer_queue_short)
                compact && steer -> stringResource(R.string.composer_steer_short)
                compact && !mode.queuedPlaceholder -> stringResource(R.string.composer_short_hint)
                else -> placeholder
            },
            leading = {
                OxeIconButton(
                    icon = OxeIcons.Plus,
                    contentDescription = stringResource(R.string.composer_quick_actions),
                    enabled = enabled && !busy,
                    onClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        focus.clearFocus()
                        showQuickActions = true
                    },
                )
            },
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (stops && typed) {
                    val stopDescription = stringResource(R.string.thread_stop_turn)
                    val stopAction = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        onStop()
                    }
                    if (!compact && width >= with(LocalDensity.current) { 412.dp.roundToPx() }) {
                        val stopLabel = stringResource(R.string.thread_stop_short)
                        OxeButton(
                            text = stopLabel,
                            kind = OxeButtonKind.DANGER,
                            onClick = stopAction,
                            enabled = connected && enabled,
                            modifier = Modifier.semantics { contentDescription = stopDescription },
                        )
                    } else OxeIconButton(
                        icon = OxeIcons.Stop,
                        contentDescription = stopDescription,
                        variant = OxeIconButtonVariant.Danger,
                        enabled = connected && enabled,
                        onClick = stopAction,
                    )
                }
                val motionMs = Oxe.motion.durationFast
                val trailingState = when {
                    stops && !typed -> ComposerTrailingState.STOP
                    steer && typed -> ComposerTrailingState.STEER
                    typed -> ComposerTrailingState.SEND
                    else -> ComposerTrailingState.IDLE
                }
                Box(Modifier.size(MobileLayout.target), contentAlignment = Alignment.Center) {
                    AnimatedContent(
                        targetState = trailingState,
                        transitionSpec = {
                            if (motionMs <= 0) EnterTransition.None togetherWith ExitTransition.None
                            else (fadeIn(tween(motionMs)) + scaleIn(tween(motionMs), initialScale = 0.88f)) togetherWith
                                (fadeOut(tween(motionMs)) + scaleOut(tween(motionMs), targetScale = 0.88f))
                        },
                        label = "composer_action",
                    ) { state ->
                        if (state == ComposerTrailingState.STOP) {
                            OxeIconButton(
                                icon = OxeIcons.Stop,
                                contentDescription = stringResource(R.string.thread_stop_turn),
                                variant = OxeIconButtonVariant.Inverse,
                                insetFill = true,
                                enabled = connected && enabled,
                                onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    onStop()
                                },
                            )
                        } else {
                            val desc = if (state == ComposerTrailingState.STEER) R.string.composer_steer else R.string.composer_send
                            OxeIconButton(
                                icon = ImageVector.vectorResource(R.drawable.ic_send),
                                contentDescription = stringResource(desc),
                                modifier = Modifier.semantics { if (!destination.isNullOrBlank()) stateDescription = destination },
                                variant = OxeIconButtonVariant.Primary,
                                insetFill = true,
                                enabled = connected && !busy && typed && enabled,
                                onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    val outgoing = outgoingFor(unsent, text, steer)
                                    scope.launch { send(outgoing) }
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/** Trailing composer action state for smooth circular button transitions. */
private enum class ComposerTrailingState { IDLE, SEND, STEER, STOP }

/** A message sent while the agent worked, with its line, until [latestItem] changes. */
private data class SentWhileWorking(val text: String, val line: Int, val latestItem: Any?)

@Composable
private fun StopTurnDialog(title: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    OxeConfirmDialog(
        title = stringResource(R.string.thread_stop_title),
        message = stringResource(R.string.thread_stop_body, title),
        confirm = stringResource(R.string.thread_stop_confirm),
        dismiss = stringResource(R.string.thread_stop_keep),
        onConfirm = onConfirm,
        onDismiss = onDismiss,
    )
}

// ---- loading ---------------------------------------------------------------------------------------------------------

/** The OxeChat skeleton (§7): a prompt block and four prose lines; TalkBack hears "Carregando a conversa" once. */
@Composable
private fun ConversationSkeleton(modifier: Modifier, afterMs: Long) {
    val spoken = stringResource(R.string.thread_loading)
    var shown by remember { mutableStateOf(afterMs <= 0) }
    LaunchedEffect(Unit) { delay(afterMs); shown = true }
    Column(
        modifier.fillMaxSize().padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3).clearAndSetSemantics { contentDescription = spoken },
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
    ) {
        if (!shown) return@Column
        // CR-F10-10e: the skeleton's own fill, visible in both themes (the same as the Skeleton component).
        Box(Modifier.fillMaxWidth().height(56.dp).background(Oxe.colors.borderDefault, RoundedCornerShape(OxeRadius.lg)))
        for (fraction in listOf(0.95f, 0.85f, 0.9f, 0.6f)) {
            Box(Modifier.fillMaxWidth(fraction).height(14.dp).background(Oxe.colors.borderDefault, RoundedCornerShape(OxeRadius.sm)))
        }
        Spacer(Modifier.weight(1f))
    }
}

// ---- words -----------------------------------------------------------------------------------------------------------

private fun doingRes(kind: StepKind) = when (kind) {
    StepKind.READ -> R.string.thread_doing_read
    StepKind.RUN -> R.string.thread_doing_run
    StepKind.EDIT -> R.string.thread_doing_edit
    StepKind.CREATE -> R.string.thread_doing_create
    StepKind.SEARCH -> R.string.thread_doing_search
    StepKind.OTHER -> R.string.thread_doing_other
}

private fun groupRes(kind: StepKind) = when (kind) {
    StepKind.READ -> R.plurals.thread_group_read
    StepKind.RUN -> R.plurals.thread_group_run
    StepKind.SEARCH -> R.plurals.thread_group_search
    else -> R.plurals.thread_group_other
}

private const val TITLE_MAX = 200
private const val TARGET_MAX = 160
private const val SKELETON_DELAY_MS = 300L
private const val TIMER_TICK_MS = 1_000L
private const val COPIED_MS = 1_500L
private const val PROVIDER_MAX = 40
