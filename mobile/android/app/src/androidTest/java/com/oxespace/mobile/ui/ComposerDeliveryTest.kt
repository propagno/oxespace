package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.Presence
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.protocol.RemoteAckFrame
import com.oxespace.mobile.protocol.RemoteCommandFrame
import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.RemoteErrorFrame
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ComposerDeliveryTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val streams = LiveStreams()
    private val timeline = Watched(ThreadTimeline())
    private lateinit var sent: RemoteCommandFrame

    private fun send() {
        timeline.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
            """{"thread":{"id":"t","workspaceId":"w","title":"Review","provider":"codex","status":"idle","pendingRequests":0,"updatedAt":5,"queued":0,"canSteer":false},"hasMore":false,"items":[]}""",
        )))
        streams.attach { if (it is RemoteCommandFrame) sent = it }
        val gate = PresenceGate { _, _ -> Presence.CONFIRMED }
        compose.setContent { OxeTheme { ThreadScreen("t", timeline, streams.commands, gate, connected = true) {} } }
        compose.onNode(hasSetTextAction()).performTextInput("First")
        val label = compose.activity.getString(R.string.composer_send)
        compose.onNode(hasContentDescription(label) and hasClickAction()).performClick()
        compose.onNode(hasText(compose.activity.getString(R.string.composer_sending))).assertIsDisplayed()
    }

    private fun reply() {
        compose.runOnIdle {
            timeline.onEvent(RemoteFrames.json.parseToJsonElement(
                """{"items":[{"seq":1,"item":{"type":"message","id":"m","role":"user","text":"First"}},{"seq":2,"item":{"type":"message","id":"a","role":"assistant","text":"Received"}}]}""",
            ))
        }
    }

    @Test fun confirmationKeepsTheNextDraft() {
        send()
        compose.onNode(hasSetTextAction()).performTextInput("Second")
        compose.runOnIdle { streams.onFrame(RemoteAckFrame(sent.id)) }
        compose.onNode(hasSetTextAction() and hasText("Second")).assertExists()
        compose.onNode(hasText(compose.activity.getString(R.string.composer_waiting))).assertIsDisplayed()
        reply()
        compose.onNode(hasText(compose.activity.getString(R.string.composer_waiting))).assertDoesNotExist()
    }

    @Test fun slowDesktopKeepsThePromptWithoutAnEndlessSpinner() {
        send()
        compose.runOnIdle { streams.onFrame(RemoteAckFrame(sent.id)) }
        compose.onNode(hasText(compose.activity.getString(R.string.composer_waiting))).assertIsDisplayed()
        compose.mainClock.advanceTimeBy(12_500)
        val receipt = hasText(compose.activity.getString(R.string.composer_received))
        val prompt = hasContentDescription(compose.activity.getString(R.string.thread_you_said, "First"))
        compose.onNode(receipt).assertIsDisplayed()
        compose.onNode(prompt).assertIsDisplayed()
        compose.onNode(hasText(compose.activity.getString(R.string.composer_waiting))).assertDoesNotExist()
        reply()
        compose.onNode(receipt).assertDoesNotExist()
        compose.onNode(prompt).assertIsDisplayed()
    }

    @Test fun lateConfirmationDoesNotRestartProgress() {
        send()
        reply()
        compose.runOnIdle { streams.onFrame(RemoteAckFrame(sent.id)) }
        compose.onNode(hasText(compose.activity.getString(R.string.composer_waiting))).assertDoesNotExist()
        compose.onNode(hasText(compose.activity.getString(R.string.composer_sending))).assertDoesNotExist()
    }

    @Test fun disconnectKeepsTheDraftAndEndsProgress() {
        send()
        compose.runOnIdle { streams.detach() }
        compose.onNode(hasText(compose.activity.getString(R.string.composer_sending))).assertDoesNotExist()
        compose.onNode(hasSetTextAction() and hasText("First")).assertExists()
    }

    @Test fun refusalDoesNotReplaceNewTyping() {
        send()
        compose.onNode(hasSetTextAction()).performTextInput("Second")
        compose.runOnIdle { streams.onFrame(RemoteErrorFrame(id = sent.id, code = RemoteErrorCode.FORBIDDEN)) }
        compose.onNode(hasText("First")).assertIsDisplayed()
        compose.onNode(hasSetTextAction() and hasText("Second")).assertExists()
    }

    @Test fun refusalReturnsTheMessageToTheField() {
        send()
        compose.runOnIdle { streams.onFrame(RemoteErrorFrame(id = sent.id, code = RemoteErrorCode.FORBIDDEN)) }
        compose.onNode(hasText(compose.activity.getString(R.string.composer_declined))).assertIsDisplayed()
        compose.onNode(hasSetTextAction() and hasText("First")).assertExists()
    }
}
