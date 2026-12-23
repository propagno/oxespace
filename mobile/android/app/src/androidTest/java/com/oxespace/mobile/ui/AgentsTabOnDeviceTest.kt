package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteSubscription
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Frozen acceptance test for 1.5.0 CR-A43 (A43, OXE program, phase F10). Written by the planner; the executor must not
 * edit it. CCR: docs/roadmap-1.5/ccr-phone-agents-steer.md (#689) T-P2.1. A43's store and model are done (84cf98b3);
 * this is the tab a person reaches: LiveHome has an Agents tab that lists the desktop's agents from the real `agents`
 * topic, with the five chips by state (DESIGN M7.7).
 *
 * Red at A43 (84cf98b3): LiveTab is { THREADS, REQUESTS, TERMINALS, TASKS }; there is no Agents tab to tap.
 *
 * v2 (CR-F10-9, TECH LEAD 09/11): a chip is matched by its exact label among the selectable nodes. v1 matched
 * `hasText(label, substring = true) and hasClickAction()`, which also took a row: a row is one clickable node whose
 * detail ("Working · 2 min") reuses the chip's word, so emulator run 42580922209 found two "Working" nodes.
 *
 * v3 (CR-OXE-527 (TECH LEAD, 29/11), OXE-527): the tab is matched by its label as text OR as content description. Since BRD-07 (OXE-69) a
 * bar whose labels don't fit shows only the open tab's label; the others are icons named for TalkBack (contentDescription),
 * so on the 320 dp emulator (run 46205687252) the Agents tab had no text node.
 */
@RunWith(AndroidJUnit4::class)
class AgentsTabOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()
    private val desk = ScreenDesk()

    @After
    fun tearDown() = desk.close()

    private fun row(kind: String, id: String, state: String, rev: Int, title: String) =
        """{"kind":"$kind","id":"$id","rev":$rev,"state":"$state","provider":"claude","title":"$title","since":1000}"""

    @Test
    fun theAgentsTabListsTheDesktopsAgentsWithTheFiveChips() {
        desk.serve(RemoteSubscription.AGENTS, desk.json("""{"rows":[${row("thread", "t-docs", "finished", 1, "Write the docs")},${row("pane", "p-1", "working", 2, "Run the build")}],"unavailable":[]}"""))
        val live = LiveRepository(desk.streams)
        desk.connect()
        desk.settle()
        compose.setContent { OxeTheme { LiveHome("Studio", null, live, {}, {}, {}, {}, {}) } }
        val res = compose.activity.resources

        val agentsTab = res.getString(R.string.live_tabs_agents)
        compose.onNode((hasText(agentsTab) or hasContentDescription(agentsTab)) and hasClickAction()).performClick()
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Write the docs")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("Run the build")).assertExists()
        for (chip in listOf(R.string.live_agents_chip_all, R.string.live_agents_chip_needs_you, R.string.live_agents_chip_working, R.string.live_agents_chip_failed, R.string.live_agents_chip_finished)) {
            compose.onNode(hasText(res.getString(chip)) and isSelectable()).assertExists()
        }
    }
}
