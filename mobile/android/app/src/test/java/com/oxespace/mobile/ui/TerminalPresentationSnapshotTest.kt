package com.oxespace.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.accessibility.AccessibilityRenderExtension
import com.android.resources.NightMode
import com.oxespace.mobile.approval.Presence
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.live.ConversationFetch
import com.oxespace.mobile.protocol.live.ConversationItem
import com.oxespace.mobile.protocol.live.ConversationPage
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.live.PANE_HIDDEN_REASON
import com.oxespace.mobile.protocol.live.PaneConversation
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.live.LocalClock
import com.oxespace.mobile.ui.live.TerminalKeyRow
import com.oxespace.mobile.ui.live.TerminalOptions
import com.oxespace.mobile.ui.live.TerminalScreen
import com.oxespace.mobile.ui.live.TerminalTextSize
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** The existing full-screen references stay in ScreensSnapshotTest. Add missing states and large-text semantics. */
@RunWith(Parameterized::class)
class TerminalPresentationSnapshotTest(private val night: Boolean, private val locale: String, private val large: Boolean) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{1}-dark={0}-large={2}")
        fun variants() = listOf(false, true).flatMap { dark ->
            listOf("en", "pt-rBR").flatMap { language ->
                listOf(false, true).map { big -> arrayOf<Any>(dark, language, big) }
            }
        }
    }

    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_6.copy(
            nightMode = if (night) NightMode.NIGHT else NightMode.NOTNIGHT,
            locale = locale,
            fontScale = if (large) 2f else 1f,
        ),
        renderExtensions = if (large) setOf(AccessibilityRenderExtension()) else emptySet(),
        theme = "android:Theme.Material.NoActionBar",
        maxPercentDifference = 0.1,
    )

    private val commands = LiveStreams().commands

    private fun shot(name: String, content: @Composable () -> Unit) = paparazzi.snapshot(name) {
        OxeTheme(darkTheme = night) { CompositionLocalProvider(LocalClock provides Samples.clock) { content() } }
    }

    @Test
    fun controls() {
        shot("options") {
            TerminalOptions(TerminalTextSize.MEDIUM, writable = false, onSelect = {}, onDismiss = {}, onCopy = {})
        }
        shot("ctrl") {
            Column(Modifier.fillMaxWidth().background(Oxe.colors.surfaceCanvas)) {
                TerminalKeyRow(enabled = true, ctrlActive = true, onToggleCtrl = {}, onCtrlChord = {}, onKey = {}, onPaste = {})
            }
        }
        shot("keyboard") {
            TerminalScreen(Samples.pane, Samples.terminal(), commands, Samples.presence, imeVisible = true) {}
        }
        shot("locked") {
            TerminalScreen(Samples.pane, Samples.terminal(), commands, PresenceGate { _, _ -> Presence.NOT_CONFIRMED }) {}
        }
    }

    @Test
    fun conversation() = shot("agent") {
        val conversation = PaneConversation(CoroutineScope(Dispatchers.Unconfined)) {
            ConversationFetch.NoConversation
        }.apply {
            onSnapshot(
                ConversationPage(
                    listOf(
                        ConversationItem("native:1", "user", "Fix the login redirect"),
                        ConversationItem("native:2", "assistant", "Fixed, and the tests pass."),
                    ),
                    cursor = "c-1",
                    epoch = 1,
                ),
            )
        }
        val pane = Samples.pane.copy(title = "Claude", agent = "claude", conversation = true)
        TerminalScreen(pane, Samples.terminal(), commands, Samples.presence, conversation = conversation) {}
    }

    @Test
    fun reading() {
        if (!large) return // ScreensSnapshotTest covers these seven states at the default scale.
        shot("list") { LiveHome("Studio", null, Samples.live(), {}, {}, {}, {}, {}, initialTab = LiveTab.TERMINALS) }
        shot("typing") { TerminalScreen(Samples.pane, Samples.terminal(), commands, Samples.presence) {} }
        shot("read-only") { TerminalScreen(Samples.readOnlyPane, Samples.terminal(), commands, Samples.presence) {} }
        shot("tui") { TerminalScreen(Samples.readOnlyPane, Samples.claudeTerminal(), commands, Samples.presence) {} }
        shot("loading") { TerminalScreen(Samples.readOnlyPane, Samples.terminal(loaded = false), commands, Samples.presence) {} }
        shot("hidden") {
            val hidden = Samples.terminal().also { it.onEnded(RemoteErrorCode.NOT_FOUND, PANE_HIDDEN_REASON) }
            TerminalScreen(Samples.pane, hidden, commands, Samples.presence, computer = "Studio") {}
        }
        shot("unavailable") {
            val gone = PaneConversation(CoroutineScope(Dispatchers.Unconfined)) {
                ConversationFetch.NoConversation
            }.also { it.onChanged() }
            TerminalScreen(Samples.readOnlyPane.copy(conversation = true), Samples.terminal(), commands, Samples.presence, conversation = gone, computer = "Studio") {}
        }
    }
}
