package com.oxespace.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.accessibility.AccessibilityRenderExtension
import com.android.resources.NightMode
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.RemoteQueuedPreview
import com.oxespace.mobile.protocol.RemoteToolDiff
import com.oxespace.mobile.protocol.RemoteToolDiffFile
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.ui.live.ComposerActions
import com.oxespace.mobile.ui.live.LatestChip
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.live.LocalClock
import com.oxespace.mobile.ui.live.QueuedPreview
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.live.ToolDiffView
import com.oxespace.mobile.ui.live.TurnClock
import com.oxespace.mobile.ui.live.TurnTimer
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** The existing full-screen references stay in ScreensSnapshotTest. Add missing states and large-text semantics. */
@RunWith(Parameterized::class)
class ConversationPresentationSnapshotTest(private val night: Boolean, private val locale: String, private val large: Boolean) {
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
    fun actions() = shot("sheet") {
        Column(Modifier.fillMaxWidth().background(Oxe.colors.surfaceOverlay)) {
            ComposerActions(onDismiss = {}, onPaste = {}, onCommand = {})
        }
    }

    @Test
    fun activity() = shot("bounded") {
        Column(
            Modifier.fillMaxWidth().background(Oxe.colors.surfaceCanvas).padding(OxeSpace.space4),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space4),
        ) {
            QueuedPreview(listOf(RemoteQueuedPreview("q1", "src/application/window.kt", truncated = true)), queued = 3)
            ToolDiffView(
                RemoteToolDiff(
                    files = listOf(
                        RemoteToolDiffFile("src/application/navigation/Window.kt", 1, 1),
                        RemoteToolDiffFile("src/logo.png", 0, 0),
                    ),
                    patch = "-index = 0\n+index = 1",
                    truncated = true,
                ),
            )
        }
    }

    @Test
    fun offline() = shot("shortened") {
        val timeline = Samples.timeline(loaded = false).apply {
            onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
                """{"thread":{"id":"t-1","workspaceId":"w-1","title":"Session","provider":"claude","status":"idle",
                    "pendingRequests":0,"updatedAt":5,"queued":0,"canSteer":false},"hasMore":false,"items":[
                    {"seq":1,"item":{"type":"message","id":"m1","role":"user","text":"Review session.ts","truncated":true}}]}""",
            )))
        }
        checkNotNull(timeline.store.header) { "The offline fixture must decode a complete conversation header" }
        ThreadScreen("t-1", timeline, commands, Samples.presence, connected = false) {}
    }

    @Test
    fun conversationEntry() = shot("drawer-home") {
        LiveHome("Studio", null, Samples.live(), {}, {}, {}, {}, {}, conversationFirst = true)
    }

    @Test
    fun reviewChanges() = shot("reader") {
        com.oxespace.mobile.ui.live.PatchReader(
            RemoteToolDiff(
                files = listOf(RemoteToolDiffFile("src/navigation/Window.kt", 1, 1)),
                patch = "-index = 0\n+index = 1",
                truncated = true,
            ),
        ) {}
    }

    @Test
    fun reading() {
        if (!large) return // ScreensSnapshotTest covers these screens at the default scale.
        shot("list") { LiveHome("Studio", null, Samples.live(), {}, {}, {}, {}, {}, initialTab = LiveTab.THREADS) }
        shot("working") { ThreadScreen("t-1", Samples.working(), commands, Samples.presence, connected = true) {} }
        shot("request") {
            ThreadScreen("t-1", Samples.timeline(), commands, Samples.presence, connected = true, pending = listOf(Samples.request())) {}
        }
        shot("finished") { ThreadScreen("t-1", Samples.finished(), commands, Samples.presence, connected = true) {} }
        shot("loading") {
            ThreadScreen("t-1", Samples.timeline(loaded = false), commands, Samples.presence, connected = true, knownTitle = "Fix the login redirect", skeletonAfterMs = 0) {}
        }
        shot("reference") {
            ThreadScreen("t-1", Samples.reference(), commands, Samples.presence, connected = true, pending = listOf(Samples.request())) {}
        }
        shot("long") { ThreadScreen("t-1", Samples.long(), commands, Samples.presence, connected = true) {} }
        shot("progress") {
            Column(
                Modifier.fillMaxWidth().background(Oxe.colors.surfaceCanvas).padding(OxeSpace.space4),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space4),
            ) {
                TurnTimer(TurnClock(turnElapsedMs = 185_000, quietMs = 20_000, receivedAt = Samples.clock()))
                TurnTimer(TurnClock(turnElapsedMs = 720_000, quietMs = 250_000, receivedAt = Samples.clock()))
                LatestChip {}
            }
        }
    }
}
