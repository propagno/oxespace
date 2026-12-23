package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.Presence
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

@RunWith(AndroidJUnit4::class)
class ComposerActionsOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun dismissKeepsDraftAndShortcutOnlyEditsItWhileWorking() {
        val timeline = Watched(ThreadTimeline()).apply {
            onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
                """{"thread":{"id":"t-1","workspaceId":"w-1","title":"Session","provider":"claude","status":"running",
                    "pendingRequests":0,"updatedAt":5,"queued":0,"canSteer":true},"hasMore":false,"items":[]}""",
            )))
        }
        val commands = LiveStreams().commands
        var prompts = 0
        val presence = PresenceGate { _, _ -> prompts++; Presence.CONFIRMED }
        val resources = compose.activity.resources
        compose.setContent {
            OxeTheme { ThreadScreen("t-1", timeline, commands, presence, connected = true) {} }
        }
        fun action(label: Int) = compose.onNode(hasContentDescription(resources.getString(label)) and hasClickAction())
        compose.onNode(hasSetTextAction()).performTextInput("Check the redirect")
        action(R.string.composer_quick_actions).assertIsDisplayed().performClick()
        action(R.string.composer_dismiss_actions).performClick()
        compose.onNode(hasSetTextAction() and hasText("Check the redirect")).assertExists()
        action(R.string.composer_quick_actions).performClick()
        compose.onNode(hasText("/plan") and hasClickAction()).performScrollTo().performClick()
        compose.onNode(hasSetTextAction() and hasText("/plan Check the redirect")).assertExists()
        action(R.string.thread_stop_turn).assertIsDisplayed()
        action(R.string.composer_steer).assertIsDisplayed()
        compose.runOnIdle { assertEquals("inserting a shortcut never sends", 0, prompts) }
    }
}
