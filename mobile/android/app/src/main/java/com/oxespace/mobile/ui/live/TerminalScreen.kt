package com.oxespace.mobile.ui.live

import com.oxespace.mobile.ui.components.Segmented
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextOverflow
import com.oxespace.mobile.protocol.displaySafe
import androidx.core.content.edit
import android.content.ClipData
import android.content.Context
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.RadioButton
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import com.oxespace.mobile.ui.theme.OxeFonts
import com.oxespace.mobile.ui.theme.OxeRadius
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.stateDescription
import com.oxespace.mobile.ui.icons.OxeIcons
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeAction
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.OxeButton
import com.oxespace.mobile.ui.components.OxeButtonKind
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.components.OxeTextField
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.protocol.live.CommandApi
import com.oxespace.mobile.protocol.live.CommandResult
import com.oxespace.mobile.protocol.live.TerminalBuffer
import com.oxespace.mobile.protocol.live.PaneConversation
import com.oxespace.mobile.protocol.live.showsConversationToggle
import com.oxespace.mobile.protocol.live.SizeHold
import com.oxespace.mobile.protocol.live.TerminalGrid
import com.oxespace.mobile.protocol.live.TerminalSizeHold
import com.oxespace.mobile.protocol.live.terminalGridFor
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.compose.runtime.mutableIntStateOf
import com.oxespace.mobile.protocol.live.VtCursor
import com.oxespace.mobile.protocol.live.VtLine
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.TextUnit
import com.oxespace.mobile.protocol.RemotePane
import com.oxespace.mobile.protocol.RemoteTerminalWriteArgs
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.Gated
import com.oxespace.mobile.approval.Presence
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.approval.PresenceReason
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.SecureScreen
import androidx.compose.runtime.CompositionLocalProvider
import com.oxespace.mobile.ui.theme.DarkOxeColors
import com.oxespace.mobile.ui.theme.LocalOxeColors
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.oxeColorsFor
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeColors
import com.oxespace.mobile.ui.theme.OxeSpace
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A pane's output, read-only, in the desktop's terminal colors; follows the newest line. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun TerminalScreen(pane: RemotePane, watched: Watched<TerminalBuffer>, commands: CommandApi, presence: PresenceGate, conversation: PaneConversation? = null, computer: String? = null, sizing: TerminalSizeHold? = null, imeVisible: Boolean = WindowInsets.isImeVisible, onBack: () -> Unit) {
    SecureScreen()
    val tick by watched.changes.collectAsStateWithLifecycle()
    // CR-34: the desktop hid this pane from the phone; nothing of it stays, the title and last frame included.
    // The conversation can be ended as hidden on its own stream; either one hides the whole pane.
    val conversationHidden = conversation?.let { it.state.collectAsStateWithLifecycle().value.hiddenOnDesktop } ?: false
    val hidden = remember(tick) { watched.store.hiddenOnDesktop } || conversationHidden
    val colors = Oxe.colors
    // The screen, not the raw stream (T97): unchanged lines come back as the same objects, so the list skips them.
    val lines = remember(tick) { watched.store.lines() }
    val cursor = remember(tick) { watched.store.cursor() }
    val redacted = watched.store.redacted
    val list = rememberLazyListState(initialFirstVisibleItemIndex = lines.lastIndex.coerceAtLeast(0))
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboard.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(COPIED_RESET_MS)
            copied = false
        }
    }
    fun copyText(text: String) {
        if (text.isEmpty()) return
        scope.launch {
            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("terminal", text)))
            copied = true
        }
    }
    // Follow the newest line only while the person is at the bottom. Scrolling up to read stops it; back at the
    // bottom, it starts again.
    var follow by remember { mutableStateOf(true) }
    LaunchedEffect(list) {
        snapshotFlow { list.isScrollInProgress }.collect { scrolling -> if (!scrolling) follow = !list.canScrollForward }
    }
    // The IME can resize the viewport even while a shell waits without emitting another frame.
    LaunchedEffect(list) {
        snapshotFlow { list.layoutInfo.viewportSize.height }.collect { height ->
            if (height > 0 && follow && !list.isScrollInProgress && list.layoutInfo.totalItemsCount > 0) {
                list.scrollToItem(list.layoutInfo.totalItemsCount - 1)
            }
        }
    }
    LaunchedEffect(tick) { if (follow && lines.isNotEmpty()) list.scrollToItem(lines.lastIndex) }
    // The desktop's redactor holds output up to 250 ms, so a first snapshot can be empty while the pane runs:
    // say "loading" for a second before "no output yet".
    var settling by remember { mutableStateOf(true) }
    val context = LocalContext.current
    var size by remember { mutableStateOf(terminalTextSize(readTextSize(context))) }
    var sizeMenu by remember { mutableStateOf(false) }
    // A46: Screen · Conversation, only when the desktop says the pane's agent has a conversation; it opens on
    // Conversation (DESIGN M6.11), read only.
    val offersConversation = conversation != null && showsConversationToggle(pane)
    var showingConversation by rememberSaveable(pane.id) { mutableStateOf(true) }
    val reading = offersConversation && showingConversation
    // 1.5.0 · While the Screen view is on screen the CLI draws for this phone: the phone holds the pane's size, renews
    // it, and lets go when the view closes, the conversation is shown instead, or the app leaves the foreground.
    var grid by remember(pane.id) { mutableStateOf<TerminalGrid?>(null) }
    val sizeHold = sizing?.state?.collectAsStateWithLifecycle()?.value ?: SizeHold.NONE
    if (sizing != null) {
        val onScreen = !hidden && !reading
        var resumes by remember { mutableIntStateOf(0) }
        LaunchedEffect(pane.id, grid, onScreen, resumes) {
            val wanted = grid
            if (onScreen && wanted != null) {
                // The keyboard and a rotation change the view over a few frames; ask once it settles.
                delay(SIZE_SETTLE_MS)
                sizing.hold(pane.id, wanted)
            } else {
                sizing.release(pane.id)
            }
        }
        LifecycleResumeEffect(pane.id) {
            resumes++
            onPauseOrDispose { sizing.release(pane.id) }
        }
    }
    // Each view keeps its own scroll while the terminal is open: both list states live here, not in the views.
    val conversationList = rememberLazyListState()
    LaunchedEffect(watched.loaded) {
        if (watched.loaded) {
            delay(EMPTY_GRACE_MS)
            settling = false
        }
    }
    val typing = imeVisible && pane.phoneWrite && !reading && !hidden
    val compact = LocalDensity.current.fontScale > 1.3f || typing
    Scaffold(
        containerColor = colors.surfaceCanvas,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.surfaceCanvas),
                title = {
                    // CR-F10-10 / CR-34: a hidden pane keeps its privacy; the app bar says only "Terminal".
                    if (hidden) {
                        Text(
                            stringResource(R.string.terminal_hidden_title),
                            style = MaterialTheme.typography.titleMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.semantics { heading() },
                        )
                    } else {
                        val permission = stringResource(if (pane.phoneWrite) R.string.live_phone_write else R.string.live_read_only)
                        val pillShape = RoundedCornerShape(OxeRadius.full)
                        val pillBg = if (pane.phoneWrite) colors.accentSoft else colors.surfaceRaised
                        val pillStroke = if (pane.phoneWrite) colors.accentBorder.copy(alpha = 0.55f) else colors.borderSubtle.copy(alpha = 0.42f)
                        val pillFg = if (pane.phoneWrite) colors.textAccent else colors.textSecondary
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                        ) {
                            Text(
                                displaySafe(pane.title, 200),
                                style = MaterialTheme.typography.titleMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false).semantics {
                                    heading()
                                    if (compact && pane.phoneWrite) stateDescription = permission
                                },
                            )
                            if (!compact || !pane.phoneWrite) Text(
                                permission,
                                style = MaterialTheme.typography.labelSmall,
                                color = pillFg,
                                maxLines = 1,
                                modifier = Modifier
                                    .clip(pillShape)
                                    .background(pillBg, pillShape)
                                    .border(1.dp, pillStroke, pillShape)
                                    .padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space0_5),
                            )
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
                    val canCopy = !hidden && !reading && lines.any { it.text.isNotEmpty() }
                    if (canCopy && !compact) {
                        val copyLabel = stringResource(if (copied) R.string.terminal_copied else R.string.terminal_copy_screen)
                        OxeButton(
                            text = stringResource(if (copied) R.string.terminal_copied else R.string.terminal_copy),
                            onClick = { copyText(terminalScreenText(lines)) },
                            kind = OxeButtonKind.GHOST,
                            modifier = Modifier.clearAndSetSemantics {
                                contentDescription = copyLabel
                                role = Role.Button
                                liveRegion = LiveRegionMode.Polite
                                onClick { copyText(terminalScreenText(lines)); true }
                            },
                        )
                    }
                    if (!hidden) Box {
                        val label = stringResource(R.string.terminal_text_size)
                        if (compact) OxeIconButton(
                            icon = ImageVector.vectorResource(R.drawable.ic_more),
                            contentDescription = stringResource(R.string.live_menu),
                            onClick = { sizeMenu = true },
                        ) else OxeButton(
                            text = "Aa",
                            onClick = { sizeMenu = true },
                            kind = OxeButtonKind.GHOST,
                            modifier = Modifier.clearAndSetSemantics { contentDescription = label; role = Role.Button; onClick { sizeMenu = true; true } },
                        )
                        DropdownMenu(
                            expanded = sizeMenu,
                            onDismissRequest = { sizeMenu = false },
                            containerColor = colors.surfaceOverlay,
                            shape = RoundedCornerShape(OxeRadius.xl),
                        ) {
                            if (compact && canCopy) DropdownMenuItem(
                                text = { Text(stringResource(if (copied) R.string.terminal_copied else R.string.terminal_copy_screen)) },
                                onClick = { sizeMenu = false; copyText(terminalScreenText(lines)) },
                            )
                            if (compact) Text(label, modifier = Modifier.padding(horizontal = OxeSpace.space4), style = MaterialTheme.typography.labelMedium)
                            for (option in TerminalTextSize.entries) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(sizeLabel(option))) },
                                    leadingIcon = { RadioButton(selected = option == size, onClick = null) },
                                    onClick = { size = option; writeTextSize(context, option); sizeMenu = false },
                                )
                            }
                        }
                    }
                },
            )
        },
        bottomBar = { if (pane.phoneWrite && !hidden && !reading) TerminalInput(pane.id, commands, presence, compact, typing) },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).background(colors.surfaceCanvas)) {
            if (hidden) {
                HiddenOnDesktopNotice(computer, onBack)
                return@Column
            }
            if (offersConversation) {
                Row(Modifier.padding(horizontal = OxeSpace.space4), horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2), verticalAlignment = Alignment.CenterVertically) {
                    // CR-A42b-2 (M6): the View is a segmented row, Screen · Conversation.
                    Segmented(
                        options = listOf(stringResource(R.string.terminal_conversation_screen), stringResource(R.string.terminal_conversation_conversation)),
                        selected = if (showingConversation) 1 else 0,
                        onSelect = { showingConversation = it == 1 },
                        modifier = Modifier.weight(1f).padding(vertical = OxeSpace.space2),
                    )
                }
                if (showingConversation) {
                    val bannerShape = RoundedCornerShape(OxeRadius.xl)
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space1)
                            .clip(bannerShape)
                            .background(colors.surfaceRaised, bannerShape)
                            .border(1.dp, colors.borderSubtle.copy(alpha = 0.42f), bannerShape)
                            .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
                        verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5),
                    ) {
                        Text(
                            stringResource(R.string.terminal_conversation_caption, displaySafe(pane.agent ?: pane.title, 200)),
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.textMuted,
                        )
                        // Read only: no input here; typing goes on the Screen view.
                        Text(
                            stringResource(R.string.terminal_type_on_screen),
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.textSecondary,
                        )
                    }
                }
            }
            val shownConversation = conversation?.takeIf { reading }
            if (shownConversation != null) {
                PaneConversationView(shownConversation, onShowScreen = { showingConversation = false }, computer = computer, onBack = onBack, list = conversationList)
            } else if (redacted > 0) {
                Text(
                    pluralStringResource(R.plurals.terminal_redacted, redacted.toInt(), redacted.toInt()),
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textMuted,
                    modifier = Modifier.padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
                )
            }
            if (reading) {
                // The conversation view above takes the space.
            } else if (lines.all { it.text.isEmpty() }) {
                Text(stringResource(if (watched.loaded && !settling) R.string.terminal_empty else R.string.live_loading), color = colors.textSecondary, modifier = Modifier.padding(OxeSpace.space3))
            } else {
                if (sizeHold == SizeHold.TAKEN_BACK) {
                    Text(
                        stringResource(R.string.terminal_size_taken_back),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textMuted,
                        modifier = Modifier.padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
                    )
                }
                // Wave 3/4 parity: use the active Sergipe scheme's termBg (soft charcoal in light mode, deep ink in dark)
                // paired with the scheme's dark ANSI ramp so terminal text & overlays always maintain WCAG AAA contrast.
                val activeScheme = Oxe.scheme
                val terminalPalette = remember(activeScheme) { oxeColorsFor(activeScheme, dark = true) }
                val terminalBg = if (activeScheme == OxeColorSchemeId.DEFAULT) DarkOxeColors.termBg else Oxe.colors.termBg
                Box(Modifier.fillMaxSize().background(terminalBg)) {
                    CompositionLocalProvider(LocalOxeColors provides terminalPalette) {
                        TerminalLines(
                            lines = lines,
                            cols = watched.store.cols,
                            cursor = cursor,
                            list = list,
                            fontSize = size.sp.sp,
                            colors = terminalPalette,
                            onGrid = { fits -> grid = fits },
                            onCopyLine = { line -> copyText(terminalLineText(line)) },
                        )
                        // OXE-384: scrolled up while output continues — one tap jumps back to the bottom and resumes following.
                        if (shouldShowLatestChip(follow, list.canScrollForward)) {
                            LatestChip(Modifier.align(Alignment.BottomCenter).padding(bottom = OxeSpace.space3)) {
                                follow = true
                                scope.launch { if (lines.isNotEmpty()) list.animateScrollToItem(lines.lastIndex) }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** ANSI colors 0–15 from the desktop's terminal tokens, so the phone shows the palette the person knows. */
/** How long the terminal's view must keep its size before the phone asks the desktop for that grid. */
private const val SIZE_SETTLE_MS = 350L

private fun ansiColor(colors: OxeColors, index: Int): Color = when (index) {
    0 -> colors.ansiBlack
    1 -> colors.ansiRed
    2 -> colors.ansiGreen
    3 -> colors.ansiYellow
    4 -> colors.ansiBlue
    5 -> colors.ansiMagenta
    6 -> colors.ansiCyan
    7 -> colors.ansiWhite
    8 -> colors.ansiBrightBlack
    9 -> colors.ansiBrightRed
    10 -> colors.ansiBrightGreen
    11 -> colors.ansiBrightYellow
    12 -> colors.ansiBrightBlue
    13 -> colors.ansiBrightMagenta
    14 -> colors.ansiBrightCyan
    else -> colors.ansiBrightWhite
}

/**
 * The screen's lines, only the visible ones composed (a long session stays cheap). The lines don't wrap: the list is
 * as wide as the longest line in the monospaced font, and scrolls sideways inside the screen.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TerminalLines(
    lines: List<VtLine>,
    cols: Int?,
    cursor: VtCursor? = null,
    list: LazyListState,
    fontSize: TextUnit,
    colors: OxeColors,
    onGrid: ((TerminalGrid?) -> Unit)? = null,
    onCopyLine: ((VtLine) -> Unit)? = null,
) {
    val base = TextStyle(fontFamily = OxeFonts.mono, fontSize = fontSize, color = colors.termFg)
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val charWidth = remember(fontSize, density) { measurer.measure("0", base).size.width }
    val lineHeight = remember(fontSize, density) { measurer.measure("0", base).size.height }
    // A45: with the desktop's width known the grid is exactly that wide and pans sideways on a narrow phone;
    // without it (an older desktop) it is as wide as the longest line, as in 1.4.3.
    val longest = remember(lines, cols, cursor) { cols ?: maxOf(lines.maxOfOrNull { it.text.length } ?: 0, cursor?.col?.plus(1) ?: 0) }
    val padding = OxeSpace.space3
    // CR-A45 (T-P3.1): nothing is clipped silently. A grid wider than the view says it pans, and offers to fit the width.
    var fit by rememberSaveable { mutableStateOf(false) }
    val copyLineLabel = stringResource(R.string.terminal_copy_line)
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // 1.5.0 · The grid that fits this view at this font, for the desktop to draw the CLI in.
        val verticalInset = if (maxHeight < 144.dp) OxeSpace.space1 else padding
        if (onGrid != null) {
            val inset = with(density) { (padding * 2).roundToPx() }
            val vertical = with(density) { (verticalInset * 2).roundToPx() }
            val fits = if (constraints.hasBoundedWidth && constraints.hasBoundedHeight) {
                terminalGridFor(constraints.maxWidth - inset, constraints.maxHeight - vertical, charWidth, lineHeight)
            } else null
            LaunchedEffect(fits) { onGrid(fits) }
        }
        val view = maxWidth
        val grid = with(density) { (charWidth * longest).toDp() }
        val wider = grid + padding * 2 > view
        val fitted = fit && wider && grid.value > 0f
        val scale = if (fitted) ((view - padding * 2) / grid).coerceIn(0.1f, 1f) else 1f
        val style = if (fitted) base.copy(fontSize = fontSize * scale) else base
        val content = if (fitted) view else grid + padding * 2
        Column(Modifier.fillMaxSize()) {
            if (wider) {
                val short = density.fontScale > 1.3f
                val hint = stringResource(R.string.terminal_pan_hint, longest.toString())
                val fitLabel = stringResource(R.string.terminal_fit_width)
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = OxeSpace.space3),
                    horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        if (fitted) "" else if (short) stringResource(R.string.terminal_pan_short) else hint,
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textMuted,
                        modifier = Modifier.weight(1f).semantics { if (short && !fitted) contentDescription = hint },
                    )
                    OxeButton(
                        text = if (short) stringResource(R.string.terminal_fit_short) else fitLabel,
                        modifier = Modifier.semantics {
                            selected = fitted
                            if (short) contentDescription = fitLabel
                        },
                        onClick = { fit = !fit },
                        kind = if (fitted) OxeButtonKind.PRIMARY else OxeButtonKind.GHOST,
                    )
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth().then(if (fitted) Modifier else Modifier.horizontalScroll(rememberScrollState()))) {
                LazyColumn(
                    state = list,
                    contentPadding = PaddingValues(horizontal = padding, vertical = verticalInset),
                    modifier = Modifier.fillMaxHeight().width(maxOf(content, view)),
                ) {
                    items(lines.size) { index ->
                        val line = lines[index]
                        val cursorCol = if (cursor?.row == index) cursor.col else null
                        val lineModifier = if (onCopyLine != null && line.text.isNotBlank()) {
                            Modifier.combinedClickable(
                                onClick = {},
                                onLongClick = { onCopyLine(line) },
                                onLongClickLabel = copyLineLabel,
                            )
                        } else {
                            Modifier
                        }
                        Text(
                            remember(line, colors, cursorCol) { colored(line, colors, cursorCol) },
                            style = style,
                            softWrap = false,
                            maxLines = 1,
                            modifier = lineModifier,
                        )
                    }
                }
            }
        }
    }
}

/**
 * OXE-384: renders SGR foreground/background colors 0–15, bold, dim (SGR 2), underline (SGR 4), reverse video (SGR 7),
 * and an optional block cursor at [cursorCol].
 */
internal fun colored(line: VtLine, colors: OxeColors, cursorCol: Int? = null): AnnotatedString = buildAnnotatedString {
    append(line.text)
    for (run in line.runs) {
        val hasStyle = run.color != null || run.background != null || run.bold || run.dim || run.underline || run.inverse
        if (!hasStyle) continue
        val baseFg = run.color?.let { ansiColor(colors, it) }
        val baseBg = run.background?.let { ansiColor(colors, it) }
        val rawFg = if (run.inverse) (baseBg ?: colors.termBg) else baseFg
        val bg = if (run.inverse) (baseFg ?: colors.termFg) else (baseBg ?: Color.Unspecified)
        val fg = when {
            run.dim -> (rawFg ?: colors.termFg).copy(alpha = DIM_ALPHA)
            rawFg != null -> rawFg
            else -> Color.Unspecified
        }
        addStyle(
            SpanStyle(
                color = fg,
                background = bg,
                fontWeight = if (run.bold) FontWeight.Bold else null,
                textDecoration = if (run.underline) TextDecoration.Underline else null,
            ),
            run.start,
            run.end,
        )
    }
    if (cursorCol != null && cursorCol >= 0) {
        if (cursorCol >= length) append(" ".repeat(cursorCol - length + 1))
        val ch = if (cursorCol < line.text.length) line.text[cursorCol] else ' '
        val end = if (ch.isHighSurrogate() && cursorCol + 1 < line.text.length) cursorCol + 2 else cursorCol + 1
        addStyle(SpanStyle(color = colors.termBg, background = colors.termFg), cursorCol, end)
    }
}

internal fun terminalLineText(line: VtLine): String = line.text.trimEnd()

internal fun terminalScreenText(lines: List<VtLine>): String = lines.joinToString("\n") { it.text.trimEnd() }.trimEnd('\n')

internal fun shouldShowLatestChip(follow: Boolean, canScrollForward: Boolean): Boolean = !follow && canScrollForward

private const val DIM_ALPHA = 0.55f
private const val COPIED_RESET_MS = 2_000L

/**
 * Typing into a pane the person allowed from the phone, at the desktop. The line goes in pieces of at most 4 KiB, then Enter
 * as its own write a beat later (an empty field sends just Enter); a refusal (the desktop turned typing off meanwhile)
 * says so and keeps the text.
 */
@Composable
private fun TerminalInput(paneId: String, commands: CommandApi, presence: PresenceGate, compact: Boolean, typing: Boolean) {
    val scope = rememberCoroutineScope()
    // Opening a terminal the phone can type into asks right away (MB-M-01); inside the window nothing is shown.
    var unlocked by remember(paneId) { mutableStateOf(if (presence.windowOpen()) Presence.CONFIRMED else null) }
    LaunchedEffect(paneId) { if (unlocked != Presence.CONFIRMED) unlocked = presence.confirm(PresenceReason.TYPE) }
    if (unlocked != Presence.CONFIRMED) {
        LockedInput(unlocked) { scope.launch { unlocked = presence.confirm(PresenceReason.TYPE) } }
        return
    }
    var text by rememberSaveable(paneId) { mutableStateOf("") }
    var ctrlActive by rememberSaveable(paneId) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val context = LocalContext.current
    var message by remember { mutableStateOf<Int?>(null) }
    var askLines by remember { mutableStateOf(0) }

    fun sendRaw(bytes: String) {
        busy = true
        scope.launch {
            when (val gated = presence.run(PresenceReason.TYPE) { commands.terminalWrite(RemoteTerminalWriteArgs(paneId, bytes)) }) {
                is Gated.Blocked -> message = presenceMessage(gated.reason)
                is Gated.Done -> message = commandMessage(gated.value)
            }
            busy = false
        }
    }

    fun sendLine() {
        busy = true
        scope.launch {
            val pieces = terminalPieces(text)
            var sent = 0
            val gated = presence.run(PresenceReason.TYPE) {
                var result: CommandResult = CommandResult.Done(null)
                for (piece in pieces) {
                    // T18-d: Enter is its own write, a beat after the text, so the CLI doesn't read the line as a paste.
                    if (sent == pieces.lastIndex && sent > 0) delay(TERMINAL_ENTER_DELAY_MS)
                    result = commands.terminalWrite(RemoteTerminalWriteArgs(paneId, piece))
                    if (result !is CommandResult.Done) break
                    sent++
                }
                result
            }
            when (gated) {
                // The window closed meanwhile and the person didn't open it again: the text stays.
                is Gated.Blocked -> message = presenceMessage(gated.reason)
                is Gated.Done -> {
                    message = commandMessage(gated.value)
                    // What went through is in the terminal already: only the rest stays, so sending again can't repeat it.
                    text = unsentText(pieces, sent)
                }
            }
            busy = false
        }
    }

    // SECURITY #386: hidden characters are shown, not sent; several lines ask first. This covers Colar and the keyboard's
    // own paste alike. The Send button and the keyboard's Send key (OXE-384) both come here.
    fun submit() {
        when (val check = lineCheck(text)) {
            is LineCheck.Hidden -> { text = check.shown; message = R.string.terminal_hidden_shown }
            is LineCheck.Lines -> askLines = check.count
            LineCheck.Clear -> sendLine()
        }
    }

    if (askLines > 0) {
        AlertDialog(
            onDismissRequest = { askLines = 0 },
            text = { Text(pluralStringResource(R.plurals.terminal_paste_lines, askLines, askLines)) },
            confirmButton = { OxeButton(stringResource(R.string.terminal_input_send), onClick = { askLines = 0; sendLine() }) },
            dismissButton = { OxeButton(stringResource(R.string.terminal_cancel), onClick = { askLines = 0 }, kind = OxeButtonKind.GHOST) },
        )
    }
    Column(Modifier.fillMaxWidth().background(Oxe.colors.surfaceCanvas).navigationBarsPadding().imePadding()) {
        HorizontalDivider(color = Oxe.colors.borderSubtle.copy(alpha = 0.42f))
        Column(
            Modifier.fillMaxWidth().padding(horizontal = OxeSpace.space3, vertical = if (typing) OxeSpace.space1 else OxeSpace.space2),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
        ) {
            message?.let { Notice(NoticeIntent.WARNING, title = stringResource(it), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
            val clipboard = LocalClipboard.current
            var showKeys by remember(typing) { mutableStateOf(!typing) }
            if (showKeys || ctrlActive) KeyRow(
                enabled = !busy,
                ctrlActive = ctrlActive,
                onToggleCtrl = { ctrlActive = !ctrlActive },
                onCtrlChord = { chord ->
                    ctrlActive = false
                    sendRaw(chord.bytes)
                },
                onKey = { key ->
                    ctrlActive = false
                    sendRaw(key.bytes)
                },
                // Colar puts the clipboard in the field, so the person sees it before it goes.
                onPaste = {
                    scope.launch {
                        val pasted = clipboard.getClipEntry()?.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
                        if (!pasted.isNullOrEmpty()) text += pasted
                    }
                },
                fadeColor = Oxe.colors.surfaceCanvas,
            )
            Row(Modifier.height(IntrinsicSize.Min), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                if (typing) OxeIconButton(
                    icon = OxeIcons.Keyboard,
                    contentDescription = stringResource(R.string.terminal_keys_toggle),
                    modifier = Modifier.semantics { selected = showKeys || ctrlActive },
                    onClick = { showKeys = !showKeys; ctrlActive = false },
                )
                OxeTextField(
                    value = text,
                    onValueChange = { next ->
                        val chord = if (ctrlActive && !busy) stickyCtrlInput(text, next) else null
                        if (chord != null) {
                            ctrlActive = false
                            message = null
                            sendRaw(chord)
                        } else {
                            text = next
                            message = null
                        }
                    },
                    placeholder = stringResource(if (compact) R.string.terminal_input_short else R.string.terminal_input_placeholder),
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = OxeFonts.mono),
                    modifier = Modifier.weight(1f),
                    // OXE-384: the keyboard's action key is Send and does what the button does, under the same conditions.
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { if (!busy && text.isNotEmpty()) submit() }),
                )
                if (compact) OxeIconButton(
                    icon = ImageVector.vectorResource(R.drawable.ic_send),
                    contentDescription = stringResource(R.string.terminal_input_send),
                    onClick = { submit() },
                    enabled = !busy && text.isNotEmpty(),
                ) else OxeButton(
                    stringResource(R.string.terminal_input_send),
                    onClick = { submit() },
                    // OXE-102 CA-4: off with an empty field (the key row's Enter key covers a bare Enter); as tall as the field.
                    modifier = Modifier.fillMaxHeight(),
                    enabled = !busy && text.isNotEmpty(),
                )
            }
        }
    }
}

/** In place of the input until the person proves it's them: why, and a button to try again. */
/** Special terminal keys row (DESIGN #744: keycaps stay in OxeFonts.mono). */
@Composable
private fun KeyRow(
    enabled: Boolean,
    ctrlActive: Boolean,
    onToggleCtrl: () -> Unit,
    onCtrlChord: (CtrlChord) -> Unit,
    onKey: (TerminalKey) -> Unit,
    onPaste: () -> Unit,
    fadeColor: Color,
) {
    androidx.compose.runtime.CompositionLocalProvider(
        androidx.compose.material3.LocalTextStyle provides MaterialTheme.typography.labelMedium.copy(fontFamily = OxeFonts.mono)
    ) {
        TerminalKeyRow(
            enabled = enabled,
            ctrlActive = ctrlActive,
            onToggleCtrl = onToggleCtrl,
            onCtrlChord = onCtrlChord,
            onKey = onKey,
            onPaste = onPaste,
            fadeColor = fadeColor,
        )
    }
}

@Composable
private fun LockedInput(presence: Presence?, onConfirm: () -> Unit) {
    Column(Modifier.fillMaxWidth().background(Oxe.colors.surfaceCanvas).navigationBarsPadding().imePadding()) {
        HorizontalDivider(color = Oxe.colors.borderSubtle.copy(alpha = 0.42f))
        Column(
            Modifier.fillMaxWidth().padding(OxeSpace.space3),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
        ) {
            val why = if (presence == Presence.NO_SCREEN_LOCK) R.string.presence_no_screen_lock else R.string.presence_locked
            // While the first prompt is up there is nothing to press; without a screen lock pressing would change nothing.
            val confirm = stringResource(R.string.presence_confirm)
            Notice(
                NoticeIntent.WARNING,
                title = stringResource(why),
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                actions = if (presence == Presence.NOT_CONFIRMED) listOf(NoticeAction(confirm, onConfirm)) else emptyList(),
            )
        }
    }
}

/** How long an empty first snapshot reads as "loading": the redactor delays output up to 250 ms. */
private const val EMPTY_GRACE_MS = 1_000L

/** Characters per terminal.write; ASCII-heavy input keeps it under the contract's 4 KiB. */
private const val TERMINAL_PIECE = 1_000

/** What the Enter key sends to a terminal. */
private const val ENTER = "\r"

/** A typed line as terminal.write pieces; Enter is always the last piece, on its own. An empty field is Enter alone. */
internal fun terminalPieces(text: String): List<String> = text.chunked(TERMINAL_PIECE) + ENTER

/**
 * T18-d: how long Enter waits after the text, as the desktop's TerminalManager.submit does, so Claude Code and Codex
 * submit the line instead of taking it as a paste.
 */
internal const val TERMINAL_ENTER_DELAY_MS = 80L

/** What's left to type after [sent] pieces went through; empty when all did. Enter is the send button's, not the field's. */
internal fun unsentText(pieces: List<String>, sent: Int): String = pieces.take(pieces.size - 1).drop(sent).joinToString("")

internal fun sizeLabel(size: TerminalTextSize): Int = when (size) {
    TerminalTextSize.SMALL -> R.string.terminal_size_small
    TerminalTextSize.MEDIUM -> R.string.terminal_size_medium
    TerminalTextSize.LARGE -> R.string.terminal_size_large
}

/** The terminal's text size lives on the phone only; screenshots and a failed read get the default. */
internal fun readTextSize(context: Context): String? =
    runCatching { context.getSharedPreferences(TERMINAL_PREFS, Context.MODE_PRIVATE).getString(TEXT_SIZE_KEY, null) }.getOrNull()

internal fun writeTextSize(context: Context, size: TerminalTextSize) {
    runCatching { context.getSharedPreferences(TERMINAL_PREFS, Context.MODE_PRIVATE).edit { putString(TEXT_SIZE_KEY, size.name) } }
}

private const val TERMINAL_PREFS = "terminal"
private const val TEXT_SIZE_KEY = "textSize"
