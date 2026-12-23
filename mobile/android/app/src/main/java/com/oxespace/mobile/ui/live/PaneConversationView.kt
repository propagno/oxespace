package com.oxespace.mobile.ui.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteTextLimits
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.protocol.displaySafeBlock
import com.oxespace.mobile.protocol.live.PaneConversation
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeAction
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.OxeButton
import com.oxespace.mobile.ui.components.OxeButtonKind
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import kotlinx.coroutines.launch

private const val PANE_PROMPT_ACCENT_TINT = 0.08f

/**
 * CR-34 (DESIGN 08/11): the desktop hid this pane from the phone. An info Notice takes the screen's place, names the
 * computer only (never the pane), and offers one way back.
 */
@Composable
internal fun HiddenOnDesktopNotice(computer: String?, onBack: () -> Unit) {
    val name = computer ?: stringResource(R.string.home_unknown_desktop)
    Notice(
        NoticeIntent.INFO,
        title = stringResource(R.string.terminal_hidden_on_desktop, displaySafe(name, 200)),
        modifier = Modifier.padding(OxeSpace.space4).semantics { liveRegion = LiveRegionMode.Polite },
        actions = listOf(NoticeAction(stringResource(R.string.terminal_hidden_back), onBack)),
    )
}

/**
 * 1.5.0 A46: a terminal agent's own CLI conversation, read only. Load earlier at the top, the marker line when the
 * agent started a new conversation, follows new messages only at the bottom, a Latest chip otherwise, and the Notice
 * with Show the screen when the conversation can't be read any more.
 */
@Composable
fun PaneConversationView(
    conversation: PaneConversation,
    onShowScreen: () -> Unit,
    computer: String? = null,
    onBack: (() -> Unit)? = null,
    // Hoisted by the terminal so the conversation keeps its scroll while the person looks at the screen.
    list: LazyListState = rememberLazyListState(),
) {
    val state by conversation.state.collectAsStateWithLifecycle()
    val colors = Oxe.colors
    val scope = rememberCoroutineScope()
    var atBottom by remember { mutableStateOf(true) }
    LaunchedEffect(list) {
        snapshotFlow { !list.canScrollForward }.collect { bottom ->
            atBottom = bottom
            if (bottom) conversation.seen()
        }
    }
    LaunchedEffect(state.items) {
        if (conversation.follow(atBottom) && state.items.isNotEmpty()) list.scrollToItem(maxOf(0, list.layoutInfo.totalItemsCount - 1))
    }
    when {
        // CR-34: hidden is its own Notice, not "unavailable" (that one offers Show the screen, which is gone too).
        state.hiddenOnDesktop -> HiddenOnDesktopNotice(computer, onBack ?: onShowScreen)
        state.unavailable -> Notice(
            NoticeIntent.INFO,
            title = stringResource(R.string.terminal_conversation_unavailable),
            modifier = Modifier.padding(OxeSpace.space4).semantics { liveRegion = LiveRegionMode.Polite },
            actions = listOf(NoticeAction(stringResource(R.string.terminal_conversation_show_screen), onShowScreen)),
        )
        state.items.isEmpty() -> Text(
            stringResource(R.string.terminal_conversation_empty),
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
            modifier = Modifier.padding(OxeSpace.space4),
        )
        else -> Box(Modifier.fillMaxSize().background(colors.surfaceCanvas)) {
            LazyColumn(
                state = list,
                contentPadding = PaddingValues(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
                modifier = Modifier.fillMaxSize(),
            ) {
                if (state.olderCursor != null) {
                    item(key = "older") {
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            OxeButton(
                                text = stringResource(R.string.thread_load_older),
                                onClick = conversation::loadEarlier,
                                kind = OxeButtonKind.GHOST,
                            )
                        }
                    }
                }
                if (state.newConversation) {
                    item(key = "marker") {
                        Row(
                            Modifier.fillMaxWidth().padding(vertical = OxeSpace.space1),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
                        ) {
                            HorizontalDivider(Modifier.weight(1f), color = colors.borderSubtle.copy(alpha = 0.42f))
                            Text(
                                stringResource(R.string.terminal_conversation_new_conversation),
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textMuted,
                            )
                            HorizontalDivider(Modifier.weight(1f), color = colors.borderSubtle.copy(alpha = 0.42f))
                        }
                    }
                }
                // OXE-385: a terminal agent's messages as OxeChat draws them: hidden and bidi characters written out
                // (displaySafeBlock), the agent's Markdown with its copyable code blocks, the text selectable.
                items(state.items, key = { it.id }) { item ->
                    val shown = displaySafeBlock(item.text, RemoteTextLimits.ITEM_TEXT)
                    if (item.role == "user") {
                        val bubbleShape = RoundedCornerShape(OxeRadius.xl)
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                            Box(
                                Modifier
                                    .widthIn(max = 300.dp)
                                    .background(lerp(colors.surfaceCanvas, colors.accent, PANE_PROMPT_ACCENT_TINT), bubbleShape)
                                    .padding(horizontal = OxeSpace.space4, vertical = 10.dp),
                            ) {
                                SelectionContainer {
                                    Text(shown, style = MaterialTheme.typography.bodyMedium, color = colors.textPrimary)
                                }
                            }
                        }
                    } else {
                        SelectionContainer {
                            MarkdownText(shown, truncated = false)
                        }
                    }
                }
            }
            if (!atBottom && state.newCount != 0) {
                // After a gap the count is unknown: the chip says there is something newer, without a number.
                val count = state.newCount
                OxeButton(
                    if (count == null) stringResource(R.string.terminal_conversation_latest_no_count)
                    else pluralStringResource(R.plurals.terminal_conversation_latest, count, count),
                    onClick = {
                        scope.launch { list.scrollToItem(maxOf(0, list.layoutInfo.totalItemsCount - 1)) }
                        conversation.seen()
                    },
                    modifier = Modifier.align(Alignment.BottomCenter).padding(OxeSpace.space3),
                )
            }
        }
    }
}
