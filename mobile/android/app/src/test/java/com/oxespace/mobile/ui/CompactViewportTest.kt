package com.oxespace.mobile.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.SemanticsActions
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.Snapshot
import app.cash.paparazzi.SnapshotHandler
import com.android.resources.Density
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.session.DesktopStatus
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.TerminalScreen
import com.oxespace.mobile.ui.live.ThreadScreen
import java.awt.image.BufferedImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** Check visible bounds in compact layouts. A node can exist with zero room to draw. */
@RunWith(Parameterized::class)
class CompactViewportTest(private val width: Int, private val height: Int) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun devices() = listOf(arrayOf(320, 600), arrayOf(390, 850))
    }

    private object DropFrames : SnapshotHandler {
        override fun newFrameHandler(snapshot: Snapshot, frameCount: Int, fps: Int): SnapshotHandler.FrameHandler = object : SnapshotHandler.FrameHandler {
            override fun handle(image: BufferedImage) = Unit
            override fun close() = Unit
        }

        override fun close() = Unit
    }

    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_6.copy(
            locale = "pt-rBR", density = Density.MEDIUM,
            screenWidth = width, screenHeight = height, fontScale = 2f,
        ),
        theme = "android:Theme.Material.NoActionBar",
        snapshotHandler = DropFrames,
    )
    private val commands = LiveStreams().commands

    private fun RenderedScreen.visibleText(part: String) {
        assertTrue("Visible text containing $part", leavesContaining(part).any { boundsDp(it).height >= 16f })
    }

    private fun RenderedScreen.visibleEditor() {
        val editor = leaves.single { it.config.contains(SemanticsActions.SetText) }
        assertTrue("Editor must have space to type", boundsDp(editor).width >= 120f && boundsDp(editor).height >= 24f)
    }

    @Test fun thread() {
        val screen = paparazzi.render(night = true) {
            ThreadScreen("t-1", Samples.timeline(), commands, Samples.presence, connected = true, pending = listOf(Samples.request())) {}
        }
        screen.visibleEditor()
        // With an empty draft the trailing action is Stop. Steer appears after typing.
        val stop = screen.buttons().single { screen.label(it) == screen.string("thread_stop_turn") }
        assertTrue(screen.boundsDp(stop).height >= 24f)
        screen.visibleText(screen.string("composer_steer_short"))
        screen.visibleText(screen.string("thread_analyzing"))
    }

    @Test fun terminal() {
        val screen = paparazzi.render(night = true) {
            TerminalScreen(Samples.pane, Samples.terminal(), commands, Samples.presence) {}
        }
        screen.visibleEditor()
        screen.visibleText("valor secreto")
        screen.visibleText("deprecated")
    }

    @Test fun terminalWithKeyboardSpaceReserved() {
        // Simulate a reduced visible area. A real IME and inset animation still require a device.
        val screen = paparazzi.render(night = true) {
            Box(Modifier.height(360.dp)) {
                TerminalScreen(Samples.pane, Samples.terminal(), commands, Samples.presence, imeVisible = true) {}
            }
        }
        screen.visibleEditor()
        screen.visibleText("valor secreto")
        screen.visibleText("deprecated")
        assertTrue(screen.buttons().any { screen.label(it).contains(screen.string("terminal_keys_toggle")) })
    }

    @Test fun queue() {
        val screen = paparazzi.render(night = true) {
            LiveHome("Studio", null, Samples.live(), {}, {}, {}, {}, {})
        }
        val title = screen.leavesContaining(screen.string("needs_you_kind_command").uppercase()).single()
        val time = screen.leavesContaining(screen.string("thread_extras_minutes", "3")).single()
        assertTrue(screen.boundsDp(title).height > 0f && screen.boundsDp(time).height > 0f)
        assertTrue(screen.boundsDp(title).bottom <= screen.boundsDp(time).top)
        screen.visibleText(screen.string("thread_review"))
    }

    @Test fun onboarding() {
        val screen = paparazzi.render(night = true) {
            HomeScreen(DesktopStatus.Unpaired(), {}, {}, { true }, {})
        }
        assertEquals(1, screen.leavesContaining("Wi-Fi").size)
        screen.visibleText("Wi-Fi")
        // At 200% the footer and CTA are below the fold, inside the scroll container.
        assertEquals(1, screen.leavesWithText(screen.string("home_direct_connection")).size)
        assertEquals(1, screen.leavesWithText(screen.string("home_pair")).size)
    }
}
