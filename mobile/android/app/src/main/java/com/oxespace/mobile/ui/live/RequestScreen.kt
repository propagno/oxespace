package com.oxespace.mobile.ui.live

import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.RadioButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import com.oxespace.mobile.ui.theme.OxeCodeStyle
import kotlinx.coroutines.delay
import com.oxespace.mobile.ui.theme.OxeFonts
import com.oxespace.mobile.protocol.RemoteApprovalRisk
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.AnswerBlock
import com.oxespace.mobile.approval.AnswerOutcome
import com.oxespace.mobile.approval.BiometricApprovalGate
import com.oxespace.mobile.approval.RequestResponder
import com.oxespace.mobile.protocol.RemotePendingRequest
import com.oxespace.mobile.protocol.RemoteTextLimits
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.protocol.displaySafeBlock
import com.oxespace.mobile.protocol.showHidden
import com.oxespace.mobile.protocol.live.CommandApi
import com.oxespace.mobile.ui.SecureScreen
import com.oxespace.mobile.ui.components.CriticalDelayAllow
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.OxeButton
import com.oxespace.mobile.ui.components.OxeButtonKind
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.components.OxeTextField
import com.oxespace.mobile.ui.components.noticeIcon
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType
import kotlinx.coroutines.launch

private val Target = 48.dp

/**
 * A request waiting for the person, shown whole before any answer: what runs, where, which files, the risk colour
 * and the warnings the desktop shows. Every answer asks for biometrics or the device credential first.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RequestScreen(
    request: RemotePendingRequest?,
    commands: CommandApi,
    /** The conversation's provider, for "Pedido por: Claude · …". */
    provider: String? = null,
    /** The workspace's name, shown for a request at the project root instead of ".". */
    workspaceName: String? = null,
    onBack: () -> Unit,
) {
    SecureScreen()
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val responder = remember(context, commands) { RequestResponder(BiometricApprovalGate(context), commands::respondRequest) }
    var message by rememberSaveable { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    var reason by rememberSaveable { mutableStateOf("") }
    val chosen = remember { mutableStateMapOf<String, Set<String>>() }

    fun answer(decision: String?, answers: Map<String, List<String>>?) {
        val current = request ?: return
        busy = true
        scope.launch {
            message = when (val outcome = responder.answer(current, decision, answers, reason.takeIf { decision == "decline" })) {
                is AnswerOutcome.Blocked -> when (outcome.reason) {
                    AnswerBlock.DESKTOP_ONLY -> R.string.request_desktop_only
                    AnswerBlock.NOT_OFFERED -> R.string.request_refused_other
                    AnswerBlock.NOT_CONFIRMED -> R.string.request_not_confirmed
                    AnswerBlock.TRUNCATED -> R.string.request_truncated
                    AnswerBlock.IN_FLIGHT -> message; AnswerBlock.ALREADY_ANSWERED -> R.string.request_refused_not_pending
                }
                is AnswerOutcome.Sent -> answerMessage(outcome.result)
            }
            busy = false
        }
    }

    val c = Oxe.colors
    val truncated = request?.truncated == true
    val canInteract = request != null && request.answerable && !(truncated && request.kind == "question")
    val questions = if (canInteract && !truncated) request.questions.orEmpty() else emptyList()
    // Never an approval for what the phone wasn't shown in full, even if the desktop offered one.
    // Allow at critical risk waits the desktop's hold (APPROVAL_CRITICAL_ALLOW_DELAY_MS); keyed on the generation
    // and the hold, so a request raised to critical takes the hold again.
    val hold = request?.let { com.oxespace.mobile.approval.allowHoldMs(it) } ?: 0L
    var elapsed by remember(request?.requestId, request?.generation, hold) { mutableStateOf(0L) }
    LaunchedEffect(request?.requestId, request?.generation, hold) { if (hold > 0L) { delay(hold); elapsed = hold } }
    // CR-F10-3: the buttons are exactly requestActions (which decisions, and whether Allow can be pressed yet);
    // a truncated request offers Deny only. Busy goes on top. The decline field and the hold caption follow them.
    val actions = if (canInteract) requestActions(request, elapsed) else emptyList()
    val decisions = actions.map { it.decision }
    val leads = if (request != null) decisionLayout(decisions, request.risk).toMap() else emptyMap()
    val held = actions.any { it.decision == "accept" && !it.enabled }
    val hasBottomBar = canInteract && (questions.isNotEmpty() || actions.isNotEmpty())

    Scaffold(
        containerColor = c.surfaceCanvas,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = c.surfaceCanvas,
                    scrolledContainerColor = c.surfaceCanvas,
                    titleContentColor = c.textPrimary,
                    navigationIconContentColor = c.textPrimary,
                    actionIconContentColor = c.textPrimary,
                ),
                title = {
                    Text(
                        stringResource(R.string.request_title),
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = OxeType.weightSemibold),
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
        bottomBar = {
            if (hasBottomBar) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(c.surfaceCanvas)
                        .navigationBarsPadding()
                        .imePadding(),
                ) {
                    HorizontalDivider(thickness = 0.5.dp, color = c.borderSubtle.copy(alpha = 0.35f))
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
                        verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                    ) {
                        if (questions.isNotEmpty()) {
                            val complete = questions.all { question -> question.required != true || chosen[question.id].orEmpty().isNotEmpty() }
                            OxeButton(
                                stringResource(R.string.request_send_answers),
                                onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    answer(null, chosen.mapValues { it.value.toList() }.filterValues { it.isNotEmpty() })
                                },
                                enabled = !busy && complete,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        for (action in actions) {
                            val decision = action.decision
                            val label = stringResource(
                                when (decision) {
                                    "accept" -> R.string.request_decision_accept
                                    "decline" -> R.string.request_decision_decline
                                    else -> R.string.request_decision_cancel
                                },
                            )
                            val enabled = !busy && action.enabled
                            // The lead is the accent's filled button; Deny is never danger red: it is the safe answer (§6).
                            if (decision == "accept" && hold > 0L) {
                                // CR-A42b-2 (M5): Allow at critical risk waits the hold with its ring, then the biometric.
                                CriticalDelayAllow(
                                    label = label,
                                    countdown = { seconds -> stringResource(R.string.request_allow_in, seconds.toString()) },
                                    holdMs = hold,
                                    enabled = enabled,
                                    holdHint = stringResource(R.string.request_hold_to_allow),
                                    onHeld = { answer(decision, null) },
                                    requestKey = "${request.requestId}#${request.generation}",
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            } else {
                                OxeButton(
                                    label,
                                    onClick = {
                                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                        answer(decision, null)
                                    },
                                    enabled = enabled,
                                    modifier = Modifier.fillMaxWidth(),
                                    kind = if (leads[decision] == true) OxeButtonKind.PRIMARY else OxeButtonKind.SECONDARY,
                                )
                            }
                        }
                        if ("accept" in decisions) {
                            Text(
                                stringResource(
                                    when {
                                        held -> R.string.request_hold
                                        hold > 0L -> R.string.request_hold_to_allow
                                        else -> R.string.request_allow_biometric
                                    },
                                ),
                                style = MaterialTheme.typography.bodySmall,
                                color = c.textMuted,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space4),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space4),
        ) {
            message?.let {
                Text(
                    stringResource(it),
                    style = MaterialTheme.typography.bodyLarge,
                    color = c.textPrimary,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            if (request == null) {
                if (message == null) {
                    Text(
                        stringResource(R.string.request_gone),
                        style = MaterialTheme.typography.bodyLarge,
                        color = c.textSecondary,
                    )
                }
                return@Column
            }
            // What the person needs first: whether they can answer here at all.
            if (!request.answerable) DesktopOnlyNotice()
            // CR-A42b-2 (M5), 1.5.2 A7: the RiskChip above the title, then what the level means.
            Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                request.risk?.let { wire ->
                    val level = riskLevel(wire)
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RiskChip(level)
                        Text(riskMeaning(level), style = MaterialTheme.typography.labelMedium, color = c.textSecondary)
                    }
                }
                Text(
                    requestTitle(request),
                    style = MaterialTheme.typography.headlineSmall.copy(fontWeight = OxeType.weightSemibold),
                    color = c.textPrimary,
                    modifier = Modifier.semantics { heading() },
                )
                riskNote(request)?.let { NoUndoLine(it) }
            }
            // The facts, as label/value rows inside an airy tonal card: nothing read-only looks like an input (M10 §6).
            Facts(
                listOfNotNull(
                    Triple(stringResource(R.string.request_by), listOfNotNull(provider?.let { providerName(displaySafe(it, PROVIDER_MAX)) }, displaySafe(request.threadTitle, TITLE_MAX)).joinToString(" · "), false),
                    request.cwd?.let { cwd ->
                        // The project root reads as the project's name, never ".".
                        if (cwd == "." || cwd.isBlank()) {
                            Triple(stringResource(R.string.request_where), workspaceName?.let { displaySafe(it, TITLE_MAX) } ?: stringResource(R.string.request_project_folder), false)
                        } else {
                            Triple(stringResource(R.string.request_where), showHidden(cwd), true)
                        }
                    },
                    request.toolName?.let { Triple(stringResource(R.string.request_tool), displaySafe(it, TITLE_MAX), false) },
                ),
            )
            // What would run is shown whole; hidden characters are written out, never dropped or obeyed.
            request.command?.let { CodeBlock(showHidden(it)) }
            request.paths?.takeIf { it.isNotEmpty() }?.let { paths ->
                Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                    Text(
                        stringResource(R.string.request_paths),
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = OxeType.weightMedium),
                        color = c.textMuted,
                    )
                    CodeBlock(paths.joinToString("\n") { p -> showHidden(p) })
                }
            }
            // The app's notes, in its own voice, above the agent's words.
            val notes = request.warnings.orEmpty().map { displaySafeBlock(it, RemoteTextLimits.DETAIL) } +
                listOfNotNull(request.redacted?.takeIf { it > 0 }?.let { pluralStringResource(R.plurals.terminal_redacted, it.toInt(), it.toInt()) })
            if (notes.isNotEmpty()) {
                val notesShape = RoundedCornerShape(OxeRadius.xl)
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(notesShape)
                        .background(c.surfaceRaised)
                        .border(1.dp, c.borderSubtle.copy(alpha = 0.42f), notesShape)
                        .padding(OxeSpace.space4),
                    verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                ) {
                    for (note in notes) Row(horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                        Text("•", style = MaterialTheme.typography.bodyMedium, color = c.textMuted)
                        Text(note, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
                    }
                }
            }
            // The agent's own words come last, in a dashed box the app has not vouched for.
            val detail = request.detail?.let { displaySafeBlock(it, RemoteTextLimits.DETAIL) }?.takeIf { it.isNotEmpty() }
            val why = request.reason?.let { displaySafeBlock(it, RemoteTextLimits.DETAIL) }?.takeIf { it.isNotEmpty() }
            // The request's own title is never the heading: it is the agent's, so it sits here.
            val own = displaySafe(request.title, TITLE_MAX).takeIf { it.isNotBlank() }
            if (own != null || detail != null || why != null) AgentWords(listOfNotNull(own, detail).joinToString("\n").ifEmpty { null }, why)

            if (truncated) {
                Notice(
                    NoticeIntent.WARNING,
                    title = stringResource(if (request.kind == "question") R.string.request_truncated_question else R.string.request_truncated),
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            // A truncated question is answered on the desktop only: nothing to pick or send here.
            if (!canInteract) return@Column

            for (question in questions) {
                Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                    Text(
                        displaySafe(question.header ?: question.question, QUESTION_MAX),
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = OxeType.weightSemibold),
                        color = c.textPrimary,
                        modifier = Modifier.semantics { heading() },
                    )
                    if (question.header != null) {
                        Text(
                            displaySafeBlock(question.question, QUESTION_MAX),
                            style = MaterialTheme.typography.bodyMedium,
                            color = c.textSecondary,
                        )
                    }
                    val single = question.multiple != true
                    // Single choice: full-width radio rows in one group (§3a); several: checkboxes. None looks like a form field.
                    Column(
                        Modifier.then(if (single) Modifier.selectableGroup() else Modifier),
                        verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
                    ) {
                        for (option in question.options.orEmpty()) {
                            val picked = option.label in chosen[question.id].orEmpty()
                            val pick = { on: Boolean ->
                                val now = chosen[question.id].orEmpty()
                                chosen[question.id] = when {
                                    !single -> if (on) now + option.label else now - option.label
                                    on -> setOf(option.label)
                                    else -> emptySet()
                                }
                            }
                            val optionShape = RoundedCornerShape(OxeRadius.xl)
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = Target)
                                    .clip(optionShape)
                                    .background(if (picked) c.accentSoft else c.surfaceRaised)
                                    .border(1.dp, if (picked) c.accent else c.borderSubtle.copy(alpha = 0.42f), optionShape)
                                    .then(
                                        if (single) Modifier.selectable(selected = picked, role = Role.RadioButton) { pick(true) }
                                        else Modifier.toggleable(value = picked, role = Role.Checkbox) { pick(it) },
                                    )
                                    .padding(horizontal = OxeSpace.space4, vertical = OxeSpace.space3),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
                            ) {
                                if (single) RadioButton(selected = picked, onClick = null) else Checkbox(checked = picked, onCheckedChange = null)
                                Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5)) {
                                    Text(
                                        displaySafe(option.label, TITLE_MAX),
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = c.textPrimary,
                                    )
                                    option.description?.let {
                                        Text(
                                            displaySafe(it, QUESTION_MAX),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = c.textSecondary,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // The only box on the screen that looks editable.
            if ("decline" in decisions) {
                OxeTextField(
                    value = reason,
                    onValueChange = { reason = it.take(500) },
                    label = stringResource(R.string.request_decline_reason),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

/**
 * The order and emphasis of the answers (P1, as the desktop's modal since #243): on anything but a read-only request,
 * Deny comes first and is the filled button, so a hurried tap denies; Allow is outlined and still needs biometrics.
 * A request without a risk, or with a level added later, counts as risky. Cancel always comes last. Only the three
 * answers the phone knows are ever shown: a decision added to the protocol later is left to the computer rather than
 * drawn under a wrong label.
 */
internal fun decisionLayout(decisions: List<String>, risk: String?): List<Pair<String, Boolean>> {
    val lead = if (risk != null && riskLevel(risk) == RemoteApprovalRisk.LOW) "accept" else "decline"
    return decisions
        .filter { it in KNOWN_DECISIONS }
        .sortedBy { when (it) { lead -> 0; "cancel" -> 2; else -> 1 } }
        .map { it to (it == lead) }
}

/**
 * "No undo." under the risk chip (F7, DESIGN, phone high-irreversible): the warning icon and the words in the warning
 * intent, as a plain line, not a Notice. The icon is decorative; TalkBack reads the words.
 */
@Composable
private fun NoUndoLine(text: Int) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(noticeIcon(NoticeIntent.WARNING), contentDescription = null, tint = Oxe.colors.intentWarningFg, modifier = Modifier.size(16.dp))
        Text(
            stringResource(text),
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = OxeType.weightMedium),
            color = Oxe.colors.intentWarningFg,
        )
    }
}

/** On top of a request only the computer can answer: the person learns it before reading the details. */
@Composable
private fun DesktopOnlyNotice() {
    Notice(
        NoticeIntent.WARNING,
        title = stringResource(R.string.request_desktop_only_title),
        text = stringResource(R.string.request_desktop_only),
        modifier = Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
    )
}


/** Label/value rows (§6) inside an airy tonal card: the label muted, the value plain; a path in Plex Mono, cut in the middle. */
@Composable
private fun Facts(rows: List<Triple<String, String, Boolean>>) {
    if (rows.isEmpty()) return
    val c = Oxe.colors
    val shape = RoundedCornerShape(OxeRadius.xl)
    Column(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(c.surfaceRaised)
            .border(1.dp, c.borderSubtle.copy(alpha = 0.42f), shape)
            .padding(OxeSpace.space4),
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
    ) {
        for ((label, value, mono) in rows) {
            Row(
                Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
                verticalAlignment = Alignment.Top,
            ) {
                Text(label, style = MaterialTheme.typography.labelMedium, color = c.textMuted)
                Text(
                    value,
                    style = if (mono) OxeCodeStyle else MaterialTheme.typography.bodyMedium,
                    color = c.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.MiddleEllipsis,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/** "Escrito pelo agente": a dashed tonal box that opens with "O OXESpace não verificou este texto." (§6). */
@Composable
private fun AgentWords(detail: String?, why: String?) {
    val c = Oxe.colors
    val dash = c.borderDefault
    val shape = RoundedCornerShape(OxeRadius.xl)
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
        Text(
            stringResource(R.string.request_from_agent),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = OxeType.weightMedium),
            color = c.textMuted,
            modifier = Modifier.semantics { heading() },
        )
        Column(
            Modifier
                .fillMaxWidth()
                .background(c.surfaceChrome.copy(alpha = 0.5f), shape)
                .drawBehind {
                    val stroke = Stroke(width = 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 4.dp.toPx())))
                    drawRoundRect(dash, cornerRadius = CornerRadius(OxeRadius.xl.toPx()), style = stroke)
                }
                .padding(OxeSpace.space4),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
        ) {
            Text(stringResource(R.string.request_not_verified), style = MaterialTheme.typography.bodySmall, color = c.textMuted)
            detail?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary) }
            why?.let {
                Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
                    Text(stringResource(R.string.request_reason), style = MaterialTheme.typography.labelMedium, color = c.textMuted)
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
                }
            }
        }
    }
}

/**
 * A pending request's title, from the phone's own catalog by its kind (TECH LEAD R1 v2, DESIGN option b) or, for
 * critical requests with a desktop-authored impact summary (OXE-164, RN-1/RN-2), that desktop-calculated action.
 * Never reads the agent's text (`request.title`), which only shows inside "Escrito pelo agente".
 */
internal fun requestTitleString(kind: String): Int = when (kind) {
    "question", "elicitation" -> R.string.request_kind_question
    "permissions" -> R.string.request_kind_permissions
    else -> R.string.request_kind_agent
}

@Composable
fun requestTitle(request: RemotePendingRequest): String {
    val critical = request.risk?.let { riskLevel(it) == RemoteApprovalRisk.CRITICAL } == true
    if (critical) {
        desktopImpactAction(request)?.let { return it }
    }
    return stringResource(requestTitleString(request.kind))
}

private val KNOWN_DECISIONS = setOf("accept", "decline", "cancel")
private const val TITLE_MAX = 200
private const val QUESTION_MAX = 500
private const val PROVIDER_MAX = 40

// The critical hold is allowHoldMs (approval/RequestResponder.kt), shared with CriticalDelayAllow.

// ---- 1.5.0 F10 API skeleton (A44), no behaviour; MOB-A44 replaces the TODOs. Tests: RequestActionsTest, RequestRiskNoteTest. ----

/** One button a request offers, and whether it can be pressed yet. */
data class RequestAction(val decision: String, val enabled: Boolean)

/** The actions a request gets: decisionLayout's order, Deny only when truncated, none when only the desktop answers. */
@Suppress("UNUSED_PARAMETER")
fun requestActions(request: RemotePendingRequest, elapsedMs: Long): List<RequestAction> {
    if (!request.answerable) return emptyList()
    val truncated = request.truncated == true
    // A truncated question is answered on the desktop only; a truncated approval can only be denied here.
    if (truncated && request.kind == "question") return emptyList()
    val decisions = if (truncated) request.decisions.filter { it == "decline" } else request.decisions
    val allow = com.oxespace.mobile.ui.components.criticalAllowState(request.risk, elapsedMs).enabled
    return decisionLayout(decisions, request.risk).map { (decision, _) -> RequestAction(decision, enabled = decision != "accept" || allow) }
}

/** The line under the risk chip: "No undo." on a high request (F7, DESIGN), nothing otherwise. */
@Suppress("UNUSED_PARAMETER")
fun riskNote(request: RemotePendingRequest): Int? =
    request.risk?.takeIf { riskLevel(it) == RemoteApprovalRisk.HIGH }?.let { R.string.request_no_undo }
