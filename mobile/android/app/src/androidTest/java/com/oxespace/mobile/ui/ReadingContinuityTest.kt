package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import android.view.FrameMetrics
import android.view.Window
import android.os.Handler
import android.os.Looper
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import org.junit.After
import org.junit.Before
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.printToString
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.click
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
    private val durations = ConcurrentLinkedQueue<Long>()
    private val droppedReports = AtomicInteger()
    private val listener = Window.OnFrameMetricsAvailableListener { _, metrics, dropped ->
        val total = metrics.getMetric(FrameMetrics.TOTAL_DURATION)
        if (total > 0) durations.add(total)
        droppedReports.addAndGet(dropped)
    }

    @Before
    fun observeReaderFrames() {
        compose.activityRule.scenario.onActivity { activity ->
            activity.window.addOnFrameMetricsAvailableListener(listener, Handler(Looper.getMainLooper()))
        }
    }

    @After
    fun saveAggregateOnly() {
        compose.activityRule.scenario.onActivity { it.window.removeOnFrameMetricsAvailableListener(listener) }
        val sorted = durations.sorted()
        check(sorted.isNotEmpty())
        val p50 = sorted[(sorted.lastIndex * 50) / 100]
        val p95 = sorted[(sorted.lastIndex * 95) / 100]
        val values = listOf(sorted.size, p50, p95, sorted.count { it > 16_666_667L }, droppedReports.get()).joinToString(",")
        val device = InstrumentationRegistry.getInstrumentation().uiAutomation
        val file = device.executeShellCommand("sh -c 'mkdir -p /sdcard/Pictures/OxeReview && echo $values > /sdcard/Pictures/OxeReview/frame-times.csv'")
        android.os.ParcelFileDescriptor.AutoCloseInputStream(file).use { it.readBytes() }
    }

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
                "pendingRequests":0,"updatedAt":5,"queued":0,"canSteer":false},"hasMore":false,"items":[$page]}""",
        )))
        assertEquals(3000, timeline.store.items.size)
        assertEquals("Review", timeline.store.header?.title)
        val commands = LiveStreams().commands
        val gate = PresenceGate { _, _ -> error("Read-only test") }
        val connected = mutableStateOf(true)
        fun update(n: Int) {
            timeline.onEvent(RemoteFrames.json.parseToJsonElement(
                """{"items":[{"seq":3000,"item":{"type":"message","id":"m3000","role":"assistant","text":"Update $n"}}]}""",
            ))
        }
        val positions = com.oxespace.mobile.ui.live.ReaderPositions()
        val visible = mutableStateOf(true)
        compose.setContent {
            if (visible.value) OxeTheme {
                ThreadScreen("t", timeline, commands, gate, connected = connected.value, positions = positions) {}
            }
        }
        fun checkVisible(label: String) {
            compose.waitForIdle()
            try {
                compose.onNodeWithText(label, useUnmergedTree = true).assertIsDisplayed()
            } catch (e: AssertionError) {
                throw AssertionError("Expected $label. " + compose.onRoot(useUnmergedTree = true).printToString().take(9000), e)
            }
        }
        checkVisible("Entry 3000")
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(1000)
        checkVisible("Entry 1002")
        repeat(12) { n ->
            update(n)
            compose.waitForIdle()
        }
        checkVisible("Entry 1002")
        compose.runOnIdle { connected.value = false }
        compose.waitForIdle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        update(12)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.runOnIdle { connected.value = true }
        checkVisible("Entry 1002")
        assertEquals(3000, timeline.store.items.size)
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.thread_latest)).assertIsDisplayed().performTouchInput { click() }
        checkVisible("Update 12")
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(1000)
        checkVisible("Entry 1002")
        compose.runOnIdle { visible.value = false }
        compose.waitForIdle()
        update(13)
        compose.runOnIdle { visible.value = true }
        checkVisible("Entry 1002")
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.thread_latest)).assertIsDisplayed().performTouchInput { click() }
        checkVisible("Update 13")
    }
}
