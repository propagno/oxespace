package com.oxespace.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.text.style.TextOverflow
import com.oxespace.mobile.R
import com.oxespace.mobile.agents.AgentState
import com.oxespace.mobile.ui.components.*
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.live.ComposerActions
import com.oxespace.mobile.ui.live.MarkdownText
import com.oxespace.mobile.ui.theme.*
import com.oxespace.mobile.ui.theme.OxeSpace as S
import kotlinx.coroutines.launch

/** Review fixture only. No session, clipboard, native identifier, external action or persistence. */
internal const val Subject = "Revisar navegação e acessibilidade das conversas"
private val samples = listOf(
    Subject, "Revisar o login por e-mail", "Testes de integração", "Ajustar a barra de busca",
    "Histórico de alterações", "Sincronizar preferências", "Atualizar a documentação",
)
private val providers = listOf("Codex", "Claude", "Codex")
private val destinations = listOf(
    R.string.live_tabs_threads to OxeIcons.OxeChat, R.string.live_tabs_requests to OxeIcons.Bell,
    R.string.live_tabs_terminals to OxeIcons.OxeCode, R.string.live_tabs_tasks to OxeIcons.Clock,
    R.string.live_tabs_agents to OxeIcons.Agora, R.string.settings_title to OxeIcons.Settings,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReadingProposal() {
    val c = Oxe.colors
    val type = MaterialTheme.typography
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    var selected by rememberSaveable { mutableIntStateOf(-1) }
    var panel by remember { mutableIntStateOf(0) }
    val enlarged = LocalDensity.current.fontScale > 1.3f
    BackHandler(selected >= 0) { selected = -1 }
    BackHandler(drawer.isOpen) { scope.launch { drawer.close() } }
    ModalNavigationDrawer(
        drawerState = drawer, gesturesEnabled = selected < 0,
        drawerContent = {
            ModalDrawerSheet(drawerContainerColor = c.surfaceCanvas, drawerContentColor = c.textPrimary) {
                Row(Modifier.padding(S.space4), verticalAlignment = Alignment.CenterVertically) {
                    OxeMark(size = S.space8)
                    Spacer(Modifier.width(S.space3))
                    Text("Studio", style = type.titleLarge)
                }
                LazyColumn {
                    itemsIndexed(destinations) { i, entry ->
                        NavigationDrawerItem(
                            label = { Text(stringResource(entry.first)) },
                            icon = { Icon(entry.second, null) }, selected = i == 0,
                            modifier = Modifier.padding(horizontal = S.space3),
                            onClick = {
                                scope.launch { drawer.close() }
                                if (i != 0) panel = entry.first
                            },
                        )
                    }
                }
            }
        },
    ) {
        Surface(Modifier.fillMaxSize(), color = c.surfaceCanvas, contentColor = c.textPrimary) {
            Column(Modifier.safeDrawingPadding()) {
                if (selected < 0) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = S.space1), verticalAlignment = Alignment.CenterVertically) {
                        OxeIconButton(OxeIcons.Menu, stringResource(R.string.live_menu), { scope.launch { drawer.open() } })
                        Text("Studio", modifier = Modifier.weight(1f), style = type.titleMedium)
                        OxeIconButton(OxeIcons.Bell, stringResource(R.string.live_tabs_requests), { panel = R.string.live_tabs_requests })
                    }
                    LazyColumn(state = list, contentPadding = PaddingValues(bottom = S.space6)) {
                        item(key = "heading") {
                            Text(
                                stringResource(R.string.live_tabs_threads), style = type.headlineMedium,
                                modifier = Modifier.padding(horizontal = S.space5, vertical = S.space3).semantics { heading() },
                            )
                        }
                        itemsIndexed(samples, key = { i, _ -> i }) { i, title ->
                            val provider = providers[i % providers.size]
                            val active = i == 0
                            Row(
                                Modifier.fillMaxWidth().clickable(role = Role.Button) { selected = i }
                                    .padding(horizontal = S.space5, vertical = S.space3),
                                horizontalArrangement = Arrangement.spacedBy(S.space3),
                            ) {
                                if (!enlarged) ProviderAvatar(provider.lowercase(), Modifier.padding(top = S.space0_5), size = S.space5)
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(S.space1)) {
                                    Text(title, style = type.titleMedium, maxLines = if (enlarged) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(S.space2)) {
                                        if (active) StatusGlyph(AgentState.WORKING)
                                        Text(
                                            if (active) stringResource(R.string.live_status_running) else provider,
                                            style = type.bodyMedium, color = if (active) c.textAccent else c.textSecondary,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Text("${i * 3 + 2} min", style = type.labelMedium, color = c.textSecondary)
                                    }
                                }
                            }
                        }
                    }
                } else {
                    key(selected) {
                        SessionPreview(selected, back = { selected = -1 }, details = { panel = R.string.live_menu })
                    }
                }
            }
        }
    }
    if (panel != 0) {
        ModalBottomSheet(onDismissRequest = { panel = 0 }, containerColor = c.surfaceOverlay) {
            Column(Modifier.padding(S.space5)) {
                Text(if (panel == R.string.live_menu) samples[selected] else stringResource(panel), style = type.titleLarge)
                Text("Studio", style = type.bodyLarge)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ColumnScope.SessionPreview(index: Int, back: () -> Unit, details: () -> Unit) {
    val c = Oxe.colors
    val type = MaterialTheme.typography
    val provider = providers[index % providers.size]
    val narrow = LocalDensity.current.fontScale > 1.3f
    val landscape = LocalConfiguration.current.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
    val compactEditor = landscape && WindowInsets.ime.getBottom(LocalDensity.current) > 0
    var draft by rememberSaveable { mutableStateOf("") }
    var sheet by remember { mutableStateOf(false) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    var stopping by remember { mutableStateOf(false) }
    if (!compactEditor) Row(
        Modifier.fillMaxWidth().padding(horizontal = S.space1),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OxeIconButton(OxeIcons.ArrowLeft, stringResource(R.string.live_back), back)
        Row(
            Modifier.weight(1f).heightIn(min = S.space12).clickable(onClick = details),
            horizontalArrangement = Arrangement.spacedBy(S.space2), verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(samples[index], style = type.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, false))
            Icon(OxeIcons.ChevronRight, null, Modifier.size(S.space4).rotate(90f), tint = c.textSecondary)
        }

    }
    val stream = rememberLazyListState()
    LaunchedEffect(narrow, compactEditor) {
        if (narrow || compactEditor) stream.scrollToItem(1)
    }
    LazyColumn(
        Modifier.fillMaxWidth().weight(1f), state = stream,
        contentPadding = PaddingValues(horizontal = S.space4, vertical = S.space3),
        verticalArrangement = Arrangement.spacedBy(S.space5),
    ) {
        item("prompt") {
            Box(Modifier.fillMaxWidth().padding(start = if (narrow) S.space2 else S.space8), contentAlignment = Alignment.CenterEnd) {
                Text(
                    "Confira o retorno para a lista de conversas.",
                    modifier = Modifier.background(c.accentSoft, RoundedCornerShape(S.space5, S.space5, S.space1, S.space5))
                        .padding(horizontal = S.space4, vertical = S.space3),
                    color = c.textPrimary, style = type.bodyLarge,
                )
            }
        }
        item("answer") {
            Column(verticalArrangement = Arrangement.spacedBy(S.space3)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(S.space2)) {
                    OxeMark(size = S.space6)
                    Text(provider, style = type.labelLarge, color = c.textSecondary)
                }
                MarkdownText("Vou verificar a **seta da conversa** e o **botão Voltar** do Android.", truncated = false)
                Row(
                    Modifier.heightIn(min = S.space12).clickable(role = Role.Button) { expanded = !expanded },
                    horizontalArrangement = Arrangement.spacedBy(S.space2), verticalAlignment = Alignment.CenterVertically,
                ) {
                    StatusGlyph(AgentState.WORKING)
                    Text(stringResource(R.string.thread_analyzing), color = c.textAccent, style = type.labelLarge, modifier = Modifier.weight(1f, false))
                    Icon(OxeIcons.ChevronRight, null, Modifier.size(S.space4).rotate(if (expanded) 90f else 0f), tint = c.textSecondary)
                }
                if (expanded) MarkdownText("1. LiveHome.kt\n2. ThreadScreen.kt", truncated = false)
            }
        }
    }
    val hint = stringResource(R.string.composer_placeholder)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = S.space3, vertical = S.space2)
            .background(c.surfaceSunken, RoundedCornerShape(S.space6)).padding(S.space1),
        verticalAlignment = Alignment.Bottom,
    ) {
        OxeIconButton(OxeIcons.Plus, stringResource(R.string.composer_quick_actions), { sheet = true })
        BasicTextField(
            value = draft, onValueChange = { draft = it }, maxLines = if (landscape) 2 else 5,
            modifier = Modifier.weight(1f).padding(horizontal = S.space1).heightIn(min = S.space12).semantics { contentDescription = hint },
            textStyle = type.bodyLarge.copy(color = c.textPrimary), cursorBrush = SolidColor(c.accent),
            decorationBox = { editor ->
                Box(Modifier.padding(vertical = S.space2), contentAlignment = Alignment.CenterStart) {
                    if (draft.isEmpty()) Text(hint, color = c.textSecondary, style = if (narrow) type.bodyMedium else type.labelLarge, maxLines = 3)
                    editor()
                }
            },
        )
        OxeIconButton(OxeIcons.Stop, stringResource(R.string.thread_stop_turn), { stopping = true }, variant = if (draft.isEmpty()) OxeIconButtonVariant.Inverse else OxeIconButtonVariant.Danger)
        if (draft.isNotEmpty()) {
            OxeIconButton(
                androidx.compose.ui.graphics.vector.ImageVector.vectorResource(R.drawable.ic_send),
                stringResource(R.string.composer_send), { draft = "" }, variant = OxeIconButtonVariant.Primary,
            )
        }
    }
    if (stopping) OxeConfirmDialog(
        stringResource(R.string.thread_stop_title), stringResource(R.string.thread_stop_body, samples[index]),
        stringResource(R.string.thread_stop_confirm), stringResource(R.string.thread_stop_keep),
        { stopping = false }, { stopping = false },
    )
    if (sheet) ModalBottomSheet(
        onDismissRequest = { sheet = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = c.surfaceOverlay, contentColor = c.textPrimary,
    ) {
        ComposerActions(onDismiss = { sheet = false }, onPaste = { sheet = false }) {
            draft = it.insertInto(draft)
            sheet = false
        }
    }
}
