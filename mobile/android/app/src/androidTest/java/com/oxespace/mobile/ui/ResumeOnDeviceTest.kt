package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.Presence
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.protocol.RemoteCommandFrame
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.RemotePane
import com.oxespace.mobile.protocol.RemotePendingRequest
import com.oxespace.mobile.protocol.live.ChannelLinesStore
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.live.TerminalBuffer
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.ChannelScreen
import com.oxespace.mobile.ui.live.RequestScreen
import com.oxespace.mobile.ui.live.TerminalScreen
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ResumeOnDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val streams = LiveStreams()
    private val gate = PresenceGate { _, _ -> Presence.CONFIRMED }
    private val writes = AtomicInteger()
    private fun attach() = streams.attach { if (it is RemoteCommandFrame) writes.incrementAndGet() }

    // Pass -e requireIme true on a device configured to show a docked software keyboard.
    private val requireIme = InstrumentationRegistry.getArguments().getString("requireIme") == "true"

    private fun assertSendVisible(send: SemanticsNodeInteraction) {
        if (!requireIme) {
            send.assertIsDisplayed()
            return
        }
        val window = compose.activity.window.decorView
        fun keyboardTop(): Int? {
            val insets = ViewCompat.getRootWindowInsets(window) ?: return null
            val ime = WindowInsetsCompat.Type.ime()
            val height = insets.getInsets(ime).bottom
            return if (insets.isVisible(ime) && height > 0) window.height - height else null
        }
        // The terminal switches to its icon button when the IME arrives.
        compose.waitUntil(15000) {
            compose.runOnUiThread { keyboardTop() != null } && send.isDisplayed()
        }
        compose.waitForIdle()
        val bottom = send.assertIsDisplayed().fetchSemanticsNode().boundsInWindow.bottom
        val top = compose.runOnIdle { checkNotNull(keyboardTop()) }
        check(bottom <= top) { "Send ends at $bottom px, keyboard starts at $top px" }
    }

    @Test fun aDisconnectedSendNeverReplaysWithoutATap() {
        val online = mutableStateOf(true)
        val timeline = Watched(ThreadTimeline())
        timeline.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
            """{"thread":{"id":"t","workspaceId":"w","title":"Review","provider":"codex","status":"idle","pendingRequests":0,"updatedAt":5,"queued":0,"canSteer":false},"hasMore":false,"items":[]}""",
        )))
        attach()
        compose.setContent { OxeTheme { ThreadScreen("t", timeline, streams.commands, gate, connected = online.value) {} } }
        compose.onNode(hasSetTextAction()).performClick().performTextInput("My draft")
        val label = compose.activity.getString(R.string.composer_send)
        val send = compose.onNode(hasContentDescription(label) and hasClickAction() and
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Review"))
        compose.onNode(hasSetTextAction() and hasText("My draft")).assertExists()
        send.assertIsEnabled()
        assertSendVisible(send)
        assertEquals(0, writes.get())
        send.performClick()
        compose.waitUntil(5000) { writes.get() == 1 }
        compose.runOnIdle { online.value = false; streams.detach() }
        compose.onNode(hasSetTextAction() and hasText("My draft")).assertExists()
        send.assertIsNotEnabled()
        compose.runOnIdle { attach(); online.value = true }
        send.assertIsEnabled()
        compose.waitForIdle()
        assertEquals(1, writes.get())
    }

    @Test fun refreshingADecisionNeverEnablesAnAlreadyResolvedRequest() {
        val verified = mutableStateOf(true)
        val pending = mutableStateOf<RemotePendingRequest?>(RemotePendingRequest(
            threadId = "t", workspaceId = "w", threadTitle = "Review", requestId = "r", generation = 1,
            kind = "approval", title = "List files", command = "git status", decisions = listOf("accept", "decline"),
            answerable = true, createdAt = 1,
        ))
        attach()
        compose.setContent { OxeTheme {
            RequestScreen(pending.value, streams.commands, verified = verified.value, onBack = {})
        } }
        val allow = compose.onNode(hasText(compose.activity.getString(R.string.request_decision_accept)) and hasClickAction())
        allow.assertIsEnabled()
        compose.runOnIdle { verified.value = false }
        allow.assertIsNotEnabled()
        compose.onNode(hasText(compose.activity.getString(R.string.request_refreshing))).assertExists()
        compose.runOnIdle { pending.value = null; verified.value = true }
        allow.assertDoesNotExist()
        compose.onNode(hasText(compose.activity.getString(R.string.request_gone))).assertExists()
        assertEquals(0, writes.get())
    }

    @Test fun aLoadedChannelKeepsItsLongNameReadOnlyStatusAndBackAction() {
        val name = "android-release-acessibilidade-revisao-de-componentes-e-navegacao"
        val channel = ChannelLinesStore()
        channel.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
            """{"channel":{"id":"c","name":"$name","purpose":"Review"},"events":[],"hasMore":false}""",
        )))
        val backs = AtomicInteger()
        compose.setContent { OxeTheme { ChannelScreen(channel, "loading", "Studio") { backs.incrementAndGet() } } }
        val status = compose.activity.getString(R.string.live_read_only)
        compose.onNode(hasText(name)).assertIsDisplayed()
        compose.onNode(hasText(status) or hasContentDescription(status)).assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNode(hasContentDescription(compose.activity.getString(R.string.live_back)))
            .assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, backs.get()) }
    }

    @Test fun typingInTheTerminalDoesNotSendAnything() {
        val pane = RemotePane("p", "Build log", "terminal", phoneWrite = true)
        val watched = Watched(TerminalBuffer())
        attach()
        compose.setContent { OxeTheme {
            if (requireIme) TerminalScreen(pane, watched, streams.commands, gate) {}
            else TerminalScreen(pane, watched, streams.commands, gate, imeVisible = true) {}
        } }
        compose.onNode(hasSetTextAction()).performClick().performTextInput("git status")
        val send = compose.onNode(hasContentDescription(compose.activity.getString(R.string.terminal_input_send)) and
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Build log"))
        assertSendVisible(send)
        assertEquals(0, writes.get())
    }
}
