package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.agents.AgentRequest
import com.oxespace.mobile.agents.AgentRow
import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.live.ChannelLinesStore
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.ui.live.ChannelScreen
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ActivityNavigationOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun anUnavailableChannelClearsTheFeedAndStillAllowsBackNavigation() {
        val store = ChannelLinesStore()
        val resources = compose.activity.resources
        var exits = 0
        compose.setContent {
            OxeTheme { ChannelScreen(store, "release", "Studio") { exits++ } }
        }
        compose.onNodeWithText(resources.getString(R.string.live_loading)).assertIsDisplayed()
        compose.runOnIdle {
            store.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
                """{"channel":{"id":"c-1","name":"release","purpose":"Ship"},"events":[
                    {"seq":9,"kind":"failed","from":"member","label":"Ana","text":"Build stopped","truncated":true,"createdAt":1}],
                    "hasMore":true}""",
            )))
        }
        compose.onNodeWithText(resources.getString(R.string.live_channel_older)).assertIsDisplayed()
        compose.onNodeWithText(resources.getString(R.string.live_channel_truncated), useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Build stopped", useUnmergedTree = true).assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.runOnIdle { store.onRefused(RemoteErrorCode.NOT_FOUND) }
        compose.onNodeWithText(resources.getString(R.string.live_channel_gone, "Studio")).assertIsDisplayed()
        compose.onNodeWithText(resources.getString(R.string.live_channels), useUnmergedTree = true).assertIsDisplayed()
        for (text in listOf("Build stopped", "Ship", "release")) {
            compose.onNodeWithText(text, useUnmergedTree = true).assertDoesNotExist()
        }
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithContentDescription(resources.getString(R.string.live_back)).performClick()
        compose.runOnIdle { assertEquals(1, exits) }
    }

    @Test
    fun filtersPreserveDestinationsWhenAPendingRequestDisappears() {
        val live = LiveRepository()
        val resources = compose.activity.resources
        val opened = mutableListOf<String>()
        fun json(text: String) = RemoteFrames.json.parseToJsonElement(text)
        live.pendingRequests.onSnapshot(listOf(json("""{"requests":[{"threadId":"t-1","workspaceId":"w-1","threadTitle":"Build",
            "requestId":"r-1","generation":3,"kind":"approval","title":"Run tests","decisions":["accept","decline"],
            "answerable":true,"createdAt":1}]}""")))
        live.workspaces.onSnapshot(listOf(json("""{"workspaces":[{"id":"w-1","name":"Studio","active":true,
            "panes":[{"id":"p-1","title":"Build","kind":"terminal","phoneWrite":false}]}]}""")))
        live.agents.store.onSnapshot(
            listOf(
                AgentRow("thread", "t-1", "needs-you", "claude", "Build", 1, 1, AgentRequest("r-1", "Run tests", null, true)),
                AgentRow("pane", "p-1", "working", "codex", "Terminal", 2, 2),
            ),
            emptyList(),
        )
        compose.setContent {
            OxeTheme {
                LiveHome(
                    "Studio", null, live,
                    onOpenThread = { opened.add(it) },
                    onOpenRequest = { opened.add(it.requestId) },
                    onOpenTerminal = { opened.add(it.id) },
                    onEnterAddress = {}, onUnpair = {}, initialTab = LiveTab.AGENTS,
                )
            }
        }
        fun filter(label: Int) = compose.onNode(hasText(resources.getString(label)) and isSelectable())
        fun action(label: Int) = compose.onNode(hasText(resources.getString(label)) and hasClickAction())
        filter(R.string.live_agents_chip_needs_you).performScrollTo().performClick().assertIsSelected()
        action(R.string.live_agent_open_terminal).assertDoesNotExist()
        action(R.string.live_agent_review).performClick()
        compose.runOnIdle { live.pendingRequests.onSnapshot(listOf(json("""{"requests":[]}"""))) }
        action(R.string.live_agent_open_chat).performClick()
        filter(R.string.live_agents_chip_working).performScrollTo().performClick().assertIsSelected()
        action(R.string.live_agent_open_terminal).performClick()
        filter(R.string.live_agents_chip_failed).performScrollTo().performClick()
        compose.onNode(hasText(resources.getString(R.string.live_agents_empty_filter_title))).assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf("r-1", "t-1", "p-1"), opened) }
    }
}
