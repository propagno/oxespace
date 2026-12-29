package com.oxespace.mobile.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.accessibility.AccessibilityRenderExtension
import com.android.resources.NightMode
import com.oxespace.mobile.agents.AgentRequest
import com.oxespace.mobile.agents.AgentRow
import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.live.ChannelLinesStore
import com.oxespace.mobile.ui.live.ChannelScreen
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.live.LocalClock
import com.oxespace.mobile.ui.theme.OxeTheme
import java.util.Calendar
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** The existing full-screen references stay in ScreensSnapshotTest. Add missing states and large-text semantics. */
@RunWith(Parameterized::class)
class ActivityPresentationSnapshotTest(private val night: Boolean, private val locale: String, private val large: Boolean) {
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

    private fun shot(name: String, content: @Composable () -> Unit) = paparazzi.snapshot(name) {
        OxeTheme(darkTheme = night) { CompositionLocalProvider(LocalClock provides Samples.clock) { content() } }
    }

    private fun json(text: String) = RemoteFrames.json.parseToJsonElement(text)

    @Test
    fun agents() {
        val rows = listOf(
            AgentRow("thread", "t-1", "needs-you", "claude", "Fix the login redirect", 1, 1,
                AgentRequest("r-1", "Delete the build output", "critical", answerable = true)),
            AgentRow("pane", "p-1", "working", "claude", "Build the Android app", 2, 2),
            AgentRow("thread", "t-2", "finished", "codex", "Add tests for the gateway", 3, 3),
        )
        shot("available") {
            val live = Samples.live().apply { agents.store.onSnapshot(rows, emptyList()) }
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.AGENTS)
        }
        shot("partial") {
            val live = Samples.live().apply {
                agents.store.onSnapshot(
                    listOf(
                        AgentRow("thread", "t-3", "failed", "codex", "Migrate the build to Vite 7", 1, 1),
                        AgentRow("delegation", "d-1", "finished", "claude", "Review the pairing contract", 2, 2),
                    ),
                    listOf("pane"),
                )
            }
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.AGENTS)
        }
        shot("desktop") {
            val live = Samples.live().apply {
                agents.store.onSnapshot(
                    listOf(
                        AgentRow("pane", "p-1", "needs-you", "claude", "Build the Android app", 1, 1,
                            AgentRequest("r-2", "Confirm the build", null, answerable = false)),
                        AgentRow("work", "w-2", "idle", "codex", "Wait for the next build", 2, 2),
                    ),
                    emptyList(),
                )
            }
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.AGENTS)
        }
        shot("empty") {
            val live = Samples.live(empty = true).apply { agents.store.onSnapshot(emptyList(), emptyList()) }
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.AGENTS)
        }
        if (large) shot("loading") { LiveHome("Studio", null, Samples.live(), {}, {}, {}, {}, {}, initialTab = LiveTab.AGENTS) }
    }

    @Test
    fun tasks() {
        if (large) shot("active") { LiveHome("Studio", null, Samples.live(), {}, {}, {}, {}, {}, initialTab = LiveTab.TASKS) }
        shot("empty") { LiveHome("Studio", null, Samples.live(empty = true), {}, {}, {}, {}, {}, initialTab = LiveTab.TASKS) }
        val live = Samples.live().apply {
            jobs.onSnapshot(listOf(json("""{"jobs":[
                {"id":"j-1","workspaceId":"w-1","label":"Build","status":"exited","exitCode":0,"startedAt":1,"finishedAt":2},
                {"id":"j-2","workspaceId":"w-1","label":"Preview","status":"killed","exitCode":130,"startedAt":1,"finishedAt":3}]}""")))
            delegations.onSnapshot(listOf(json("""{"delegations":[
                {"id":"d-2","workspaceId":"w-1","objective":"Check the Android release","state":"failed",
                "branch":"fix/android-release","error":"Build failed","updatedAt":4}]}""")))
            check(jobs.items.value.size == 2 && delegations.items.value.single().error != null)
        }
        shot("results") {
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.TASKS)
        }
    }

    /** Keep the same fixtures as the original directory and two-author feed. */
    @Test
    fun channels() {
        shot("index") {
            val live = Samples.live(empty = true).apply {
                channels.onSnapshot(listOf(json("""{"enabled":true,"channels":[{"id":"c-1","workspaceId":"w-1","name":"release","purpose":"",
                    "members":[{"label":"Ana","provider":"claude","lead":true,"busy":false},{"label":"Rui","provider":"codex","lead":false,"busy":true}],
                    "openTasks":1,"lastSeq":2,"updatedAt":5}]}""")))
            }
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.TASKS)
        }
        // ChannelScreen formats in the device zone. Build the sample times
        // locally without changing the test JVM or the production clock.
        fun localTime(hour: Int, minute: Int) = Calendar.getInstance().apply {
            clear()
            set(2024, Calendar.JANUARY, 15, hour, minute, 0)
        }.timeInMillis
        shot("read-only") {
            val store = ChannelLinesStore().apply {
                onSnapshot(listOf(json("""{"channel":{"id":"c-1","name":"release","purpose":"Ship 1.7"},"events":[
                    {"seq":1,"kind":"message","from":"person","text":"Check the release build","createdAt":${localTime(0, 0)}},
                    {"seq":2,"kind":"result","from":"member","label":"Ana","text":"All checks passed.","createdAt":${localTime(0, 0)}}],"hasMore":false}""")))
            }
            ChannelScreen(store, knownName = "release", desktopName = "Studio", onBack = {})
        }
        val waiting = ChannelLinesStore()
        shot("loading") { ChannelScreen(waiting, "release", "Studio") {} }
        val gone = ChannelLinesStore().apply { onRefused(RemoteErrorCode.NOT_FOUND) }
        shot("gone") { ChannelScreen(gone, "release", "Studio") {} }
        val empty = ChannelLinesStore().apply {
            onSnapshot(listOf(json("""{"channel":{"id":"c-2","name":"interface","purpose":""},"events":[],"hasMore":false}""")))
        }
        shot("empty") { ChannelScreen(empty, null, "Studio") {} }
        shot("long-title") { ChannelScreen(waiting, "android-release", "Studio") {} }
        val history = ChannelLinesStore().apply {
            onSnapshot(listOf(json("""{"channel":{"id":"c-1","name":"release","purpose":""},"events":[
                {"seq":41,"kind":"failed","from":"member","label":"Ana","text":"Build stopped","createdAt":${localTime(9, 38)},"truncated":true},
                {"seq":42,"kind":"note","from":"system","text":"Retry scheduled","createdAt":${localTime(9, 40)}}],"hasMore":true}""")))
        }
        shot("history") { ChannelScreen(history, "release", "Studio") {} }
        val team = Samples.live(empty = true).apply {
            channels.onSnapshot(listOf(json("""{"enabled":true,"channels":[
                {"id":"c-1","workspaceId":"w-1","name":"android-accessibility-review","purpose":"","members":[
                {"label":"Ana","provider":"claude","lead":true,"busy":true},{"label":"Marina","provider":"codex","lead":false,"busy":false}],
                "openTasks":3,"lastSeq":2,"updatedAt":1},
                {"id":"c-2","workspaceId":"w-1","name":"design","purpose":"","members":[],"openTasks":0,"lastSeq":0,"updatedAt":1}]}""")))
        }
        shot("team") { LiveHome("Studio", null, team, {}, {}, {}, {}, {}, initialTab = LiveTab.TASKS) }
    }
}
