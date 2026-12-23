package com.oxespace.mobile.agents

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.ui.components.OxeCard
import com.oxespace.mobile.ui.components.OxeFilterChip
import com.oxespace.mobile.ui.components.OxeListRow
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.live.RiskChip
import com.oxespace.mobile.ui.live.providerName
import com.oxespace.mobile.ui.live.riskLevel
import com.oxespace.mobile.ui.components.EmptyState
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.ProviderAvatar
import com.oxespace.mobile.ui.components.Skeleton
import com.oxespace.mobile.ui.components.StatusGlyph
import com.oxespace.mobile.ui.live.ageLabel
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

/*
 * 1.5.0 F10 CR-A43 (A43). Test: androidTest AgentsTabOnDeviceTest; the rules in AgentsStoreTest / AgentsActionsTest.
 * CCR docs/roadmap-1.5/ccr-phone-agents-steer.md (#689) T-P2.1. The rows come only from the C5 `agents` topic through
 * [AgentsViewModel]; the five chips are by state (DESIGN M7.7), each with its count, and only the Needs you count is in
 * the sun. A tap follows [tapTarget]; opening a finished row marks it seen ([AgentsViewModel.open]).
 */

/** The Agents tab's icon: #606's Agora (CR-A42b-2, #627 HANDOFF-MOBILE "Icons"). */
val AgentsTabIcon: ImageVector get() = com.oxespace.mobile.ui.icons.OxeIcons.Agora

@Composable
fun AgentsScreen(
    model: AgentsViewModel,
    desktopName: String,
    modifier: Modifier = Modifier,
    hasRequest: (String) -> Boolean,
    hasPane: (String) -> Boolean,
    onOpen: (AgentTapTarget) -> Unit,
) {
    val state by model.state.collectAsStateWithLifecycle()
    var filter by rememberSaveable { mutableStateOf(AgentFilter.ALL) }
    val counts = remember(state.rows) { chipCounts(state.rows) }
    val shown = remember(state.rows, filter) { visibleRows(state.rows, filter) }
    Column(modifier.background(Oxe.colors.surfaceCanvas)) {
        Row(
            Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space1),
            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
        ) {
            for (chip in AgentFilter.entries) {
                // CR-F10-10: no count until the list has loaded; a "0" there would be a claim.
                val count = if (state.loaded) counts[chip] ?: 0 else null
                Chip(stringResource(chip.label), count, selected = chip == filter, sun = chip == AgentFilter.NEEDS_YOU && (count ?: 0) > 0) { filter = chip }
            }
        }
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = OxeSpace.space3, vertical = OxeSpace.space2),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
        ) {
            if (state.unavailable.isNotEmpty()) item {
                Notice(
                    intent = NoticeIntent.INFO,
                    title = stringResource(R.string.live_agents_partial_title),
                    text = stringResource(R.string.live_agents_partial_text),
                )
            }
            when {
                !state.loaded -> item { Skeleton(Modifier.padding(OxeSpace.space4), lines = 4) }
                state.rows.isEmpty() -> item {
                    EmptyState(
                        title = stringResource(R.string.live_agents_empty_title),
                        text = stringResource(R.string.live_agents_empty_text, desktopName),
                        icon = AgentsTabIcon,
                    )
                }
                shown.isEmpty() -> item {
                    EmptyState(
                        title = stringResource(R.string.live_agents_empty_filter_title),
                        text = stringResource(R.string.live_agents_empty_filter_text),
                        icon = AgentsTabIcon,
                    )
                }
                else -> items(shown, key = { "${it.kind}:${it.id}" }) { row ->
                    val target = tapTarget(row)
                    val label = agentAction(row, target, hasRequest, hasPane)
                    AgentListRow(row, label) {
                        model.open(row)
                        onOpen(target)
                    }
                }
            }
        }
    }
}

private val AgentFilter.label get() = when (this) {
    AgentFilter.ALL -> R.string.live_agents_chip_all
    AgentFilter.NEEDS_YOU -> R.string.live_agents_chip_needs_you
    AgentFilter.WORKING -> R.string.live_agents_chip_working
    AgentFilter.FAILED -> R.string.live_agents_chip_failed
    AgentFilter.FINISHED -> R.string.live_agents_chip_finished
}

/** A chip: a 48 dp target around a tonal pill with its label and count. [sun] puts the count, and only the count, in attn. */
@Composable
private fun Chip(label: String, count: Int?, selected: Boolean, sun: Boolean, onClick: () -> Unit) {
    OxeFilterChip(label, count, selected, highlightCount = sun, onClick = onClick)
}

/** Match LiveHome's routing. A stale request falls back to its conversation. */
internal fun agentAction(
    row: AgentRow,
    target: AgentTapTarget,
    hasRequest: (String) -> Boolean,
    hasPane: (String) -> Boolean,
): Int? = when {
    target is AgentTapTarget.Request && hasRequest(target.requestId) -> R.string.live_agent_review
    kindOf(row) == AgentKind.CONVERSATION -> R.string.live_agent_open_chat
    kindOf(row) == AgentKind.PANE && hasPane(row.id) -> R.string.live_agent_open_terminal
    markSeenOnOpen(row) != null -> R.string.live_agent_mark_seen
    else -> null
}

@Composable
private fun AgentListRow(row: AgentRow, label: Int?, onOpen: () -> Unit) {
    if (label == null) {
        OxeCard { AgentDetails(row) }
    } else {
        OxeListRow(onClick = onOpen) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                AgentDetails(row)
                HorizontalDivider(color = Oxe.colors.borderDefault)
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        stringResource(label),
                        style = MaterialTheme.typography.labelLarge,
                        color = Oxe.colors.textAccent,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(
                        if (label == R.string.live_agent_mark_seen) OxeIcons.Check else OxeIcons.ChevronRight,
                        contentDescription = null,
                        tint = Oxe.colors.textAccent,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AgentDetails(row: AgentRow) {
    val c = Oxe.colors
    val provider = displaySafe(row.provider, 40)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                Modifier.padding(end = OxeSpace.space2),
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // The adjacent text already names the provider for TalkBack.
                Box(Modifier.clearAndSetSemantics {}) { ProviderAvatar(provider) }
                Text(providerName(provider), style = MaterialTheme.typography.labelMedium, color = c.textSecondary)
            }
            AgentStatusPill(stateOf(row))
        }
        Text(displaySafe(row.title, 240), style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
        row.request?.let { request ->
            request.risk?.let { RiskChip(riskLevel(it)) }
            if (request.title.isNotBlank()) {
                Text(displaySafe(request.title, 240), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
            }
            if (!request.answerable) {
                Text(stringResource(R.string.request_desktop_only_title), style = MaterialTheme.typography.labelMedium, color = c.textSecondary)
            }
        }
        Text(
            ageLabel(row.since),
            style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
            color = c.textSecondary,
        )
    }
}

/** Crisp tonal status pill with glyph + state label. */
@Composable
private fun AgentStatusPill(state: AgentState) {
    val pillShape = RoundedCornerShape(OxeRadius.lg)
    val (bg, fg) = statePillColors(state)
    Row(
        Modifier
            .clip(pillShape)
            .background(bg, pillShape)
            .padding(horizontal = OxeSpace.space2, vertical = OxeSpace.space1),
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        StatusGlyph(state)
        Text(
            stateLabel(state),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = fg,
        )
    }
}

@Composable
private fun statePillColors(state: AgentState): Pair<Color, Color> = when (state) {
    AgentState.NEEDS_YOU -> Oxe.colors.attnBg to Oxe.colors.attnFg
    AgentState.WORKING -> Oxe.colors.accentSoft to Oxe.colors.textAccent
    AgentState.FAILED -> Oxe.colors.intentDangerBg to Oxe.colors.intentDangerFg
    AgentState.FINISHED -> Oxe.colors.intentSuccessBg to Oxe.colors.intentSuccessFg
    AgentState.IDLE,
    AgentState.STOPPED,
    AgentState.UNKNOWN,
    -> Oxe.colors.surfaceChrome to Oxe.colors.textSecondary
}

/** The row's state in the phone's words; the row's text says it, the glyph is decoration. */
@Composable
private fun stateLabel(state: AgentState): String = stringResource(
    when (state) {
        AgentState.NEEDS_YOU -> R.string.live_agents_chip_needs_you
        AgentState.WORKING -> R.string.live_agents_chip_working
        AgentState.FAILED -> R.string.live_agents_chip_failed
        AgentState.FINISHED -> R.string.live_agents_chip_finished
        AgentState.IDLE -> R.string.live_status_idle
        AgentState.STOPPED -> R.string.live_status_interrupted
        AgentState.UNKNOWN -> R.string.live_agent_state_unknown
    },
)
