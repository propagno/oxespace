package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemotePendingRequest
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.ui.components.CRITICAL_ALLOW_PRESS_MS
import com.oxespace.mobile.ui.components.CriticalDelayAllow
import com.oxespace.mobile.ui.live.RequestScreen
import com.oxespace.mobile.ui.live.requestActions
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Frozen acceptance test for 1.5.0 CR-F10-3 (A44, OXE program, phase F10). Written by the planner; the executor must not
 * edit it. MOBILE's T4 review: `requestActions(request, elapsedMs)` is implemented, but RequestScreen drew its buttons
 * from its own loop. Here the real screen, composed on a device, must draw exactly the actions requestActions gives:
 * which decisions appear, and whether Allow can be pressed yet.
 *
 * Red at T4 (f877342d): on a truncated approval the screen's own filter keeps Deny AND Cancel (RequestScreen.kt:199),
 * while requestActions keeps Deny only (A44: a truncated request can only be refused; parity rule S3).
 *
 * v2 (CR-F10-9, TECH LEAD 09/11): with the clock paused, advancing exactly the 2 s hold ends the screen's delay on the
 * boundary but draws no frame after it, so Allow could never read as enabled (emulator run 42580922209). The clock now
 * moves one frame past the hold.
 *
 * v3 (CR-OXE-527 (TECH LEAD, 29/11), OXE-527): the critical Allow is matched as a button by its label, not by a click action. Since 1.5.2 A7
 * (OXE-134 CA-2) and OXE-383 it is a press-and-hold with NO click action (a tap never allows; CriticalDelayAllowA11yTest),
 * so `hasClickAction()` found no node (run 46205687252). Once enabled it must offer the long-click and still no click.
 */
@RunWith(AndroidJUnit4::class)
class RequestScreenActionsOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val commands = LiveStreams().commands
    private val request = RemotePendingRequest(
        threadId = "t-1", workspaceId = "w", threadTitle = "Fix login", requestId = "r-1", generation = 1,
        kind = "approval", title = "Delete the build output", command = "rm -rf dist", decisions = listOf("accept", "decline", "cancel"),
        answerable = true, createdAt = 1,
    )

    private val labels by lazy {
        val res = compose.activity.resources
        mapOf(
            "accept" to res.getString(R.string.request_decision_accept),
            "decline" to res.getString(R.string.request_decision_decline),
            "cancel" to res.getString(R.string.request_decision_cancel),
        )
    }

    private fun show(shown: RemotePendingRequest) {
        compose.setContent { OxeTheme { RequestScreen(request = shown, commands = commands, onBack = {}) } }
        compose.waitForIdle()
    }

    /** The answer buttons the screen draws, by decision. */
    private fun drawnDecisions(): Set<String> = labels.filterValues { label ->
        compose.onAllNodes(hasText(label) and hasClickAction()).fetchSemanticsNodes().isNotEmpty()
    }.keys

    @Test
    fun aTruncatedApprovalDrawsExactlyTheActionsRequestActionsGives() {
        val truncated = request.copy(risk = "low", truncated = true)
        show(truncated)
        val expected = requestActions(truncated, elapsedMs = 60_000).map { it.decision }.toSet()
        assertEquals(setOf("decline"), expected)
        assertEquals("the screen draws requestActions, not its own filter", expected, drawnDecisions())
    }

    /** The critical Allow: a button with the decision's label (it holds, so it has no click action). */
    private fun criticalAllow() = hasText(labels.getValue("accept")) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button)

    @Test
    fun aCriticalAllowIsEnabledWhenRequestActionsSaysSoAndNotBefore() {
        val critical = request.copy(risk = "critical")
        compose.mainClock.autoAdvance = false
        show(critical)
        assertEquals(false, requestActions(critical, elapsedMs = 0).single { it.decision == "accept" }.enabled)
        compose.onNode(criticalAllow()).assertIsNotEnabled()
        compose.onNode(hasText(labels.getValue("decline")) and hasClickAction()).assertIsEnabled()

        compose.mainClock.advanceTimeBy(2_000)
        compose.mainClock.advanceTimeByFrame()
        compose.waitForIdle()
        assertEquals(true, requestActions(critical, elapsedMs = 2_000).single { it.decision == "accept" }.enabled)
        compose.onNode(criticalAllow()).assertIsEnabled()
            .assert(SemanticsMatcher.keyIsDefined(SemanticsActions.OnLongClick))
            .assert(!hasClickAction())
    }

    @Test
    fun switchingRequestsDuringAPressRequiresAFreshHold() {
        val key = androidx.compose.runtime.mutableStateOf("first")
        val completed = mutableListOf<String>()
        val label = labels.getValue("accept")
        compose.mainClock.autoAdvance = false
        compose.setContent {
            OxeTheme {
                val current = key.value
                CriticalDelayAllow(
                    label = label,
                    countdown = { "" },
                    holdMs = 0L,
                    enabled = true,
                    holdHint = label,
                    onHeld = { completed += current },
                    requestKey = current,
                )
            }
        }
        val button = compose.onNode(criticalAllow())
        button.performTouchInput { down(center) }
        compose.mainClock.advanceTimeBy(CRITICAL_ALLOW_PRESS_MS / 2)
        compose.runOnIdle { key.value = "second" }
        compose.mainClock.advanceTimeBy(CRITICAL_ALLOW_PRESS_MS + 100)
        button.performTouchInput { up() }
        compose.runOnIdle { assertTrue(completed.isEmpty()) }
        button.performTouchInput { down(center) }
        compose.mainClock.advanceTimeBy(CRITICAL_ALLOW_PRESS_MS + 100)
        button.performTouchInput { up() }
        compose.runOnIdle { assertEquals(listOf("second"), completed) }
    }

    @Test
    fun aRequestOnlyTheDesktopCanAnswerDrawsNoAnswerButtons() {
        val desktopOnly = request.copy(answerable = false)
        show(desktopOnly)
        assertTrue(requestActions(desktopOnly, elapsedMs = 60_000).isEmpty())
        assertEquals(emptySet<String>(), drawnDecisions())
    }
}
