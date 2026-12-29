package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Exercise the production timeline with synthetic content and no remote gateway. */
@RunWith(AndroidJUnit4::class)
class ReadingContinuityTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun readingOlderItemsWhileTheLastAnswerChanges() {
        val page = (1..3000).joinToString(",") { i ->
            val role = if (i % 2 == 1) "user" else "assistant"
            """{"seq":$i,"item":{"type":"message","id":"m$i","role":"$role","text":"Entry $i"}}"""
        }
        val timeline = Watched(ThreadTimeline())
        timeline.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
            """{"thread":{"id":"t","workspaceId":"w","title":"Review","provider":"codex","status":"idle",
                "pendingRequests":0,"updatedAt":5,"queued":0},"hasMore":false,"items":[$page]}""",
        )))
        val commands = LiveStreams().commands
        val gate = PresenceGate { _, _ -> error("Read-only test") }
        val connected = mutableStateOf(true)
        fun update(n: Int) {
            timeline.onEvent(RemoteFrames.json.parseToJsonElement(
                """{"items":[{"seq":3000,"item":{"type":"message","id":"m3000","role":"assistant","text":"Update $n"}}]}""",
            ))
        }
        compose.setContent {
            OxeTheme { ThreadScreen("t", timeline, commands, gate, connected = connected.value) {} }
        }
        compose.onNodeWithText("Entry 3000").assertIsDisplayed()
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(1000)
        compose.onNodeWithText("Entry 1002").assertIsDisplayed()
        repeat(12) { n ->
            update(n)
            compose.waitForIdle()
        }
        compose.onNodeWithText("Entry 1002").assertIsDisplayed()
        compose.runOnIdle { connected.value = false }
        compose.waitForIdle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        update(12)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.runOnIdle { connected.value = true }
        compose.onNodeWithText("Entry 1002").assertIsDisplayed()
        assertEquals(3000, timeline.store.items.size)
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.thread_latest)).assertIsDisplayed().performClick()
        compose.onNodeWithText("Update 12").assertIsDisplayed()
    }
}
