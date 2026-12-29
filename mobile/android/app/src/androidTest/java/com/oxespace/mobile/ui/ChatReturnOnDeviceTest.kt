package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.agents.AgentState
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.ui.components.workingAngle
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.rememberLiveHomeState
import com.oxespace.mobile.ui.theme.LocalOxeMotion
import com.oxespace.mobile.ui.theme.OxeTheme
import com.oxespace.mobile.ui.theme.ReducedOxeMotion
import com.oxespace.mobile.ui.theme.StandardOxeMotion
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ChatReturnOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun bothBackActionsRestoreTheScrolledListAfterHomeLeavesComposition() {
        val live = LiveRepository()
        val rows = (1..60).joinToString(",") { i ->
            """{"id":"t-$i","workspaceId":"w","title":"Chat $i","provider":"codex","status":"idle","pendingRequests":0,"updatedAt":$i}"""
        }
        live.threads.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement("""{"threads":[$rows]}""")))
        val open = mutableStateOf<String?>(null)
        val activity = compose.activity
        compose.setContent {
            OxeTheme {
                val home = rememberLiveHomeState()
                if (open.value == null) {
                    LiveHome("Studio", null, live, { open.value = it }, {}, {}, {}, {}, homeState = home)
                } else {
                    BackHandler { open.value = null }
                    TextButton(onClick = { open.value = null }) { Text("Close detail") }
                }
            }
        }
        fun tab(id: Int) = activity.getString(id).let { label ->
            compose.onNode((hasText(label) or hasContentDescription(label)) and hasClickAction())
        }
        tab(R.string.live_tabs_requests).assertIsSelected()
        tab(R.string.live_tabs_threads).performClick()
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(40)
        repeat(2) { attempt ->
            compose.onNodeWithText("Chat 20").assertIsDisplayed().performClick()
            val close = compose.onNodeWithText("Close detail").assertIsDisplayed()
            if (attempt == 0) close.performClick()
            else compose.runOnIdle { activity.onBackPressedDispatcher.onBackPressed() }
            tab(R.string.live_tabs_threads).assertIsSelected()
            compose.onNodeWithText("Chat 20").assertIsDisplayed()
        }
    }

    @Test
    fun onlyWorkingSpinsAndReducedMotionStopsIt() {
        val state = mutableStateOf(AgentState.WORKING)
        val motion = mutableStateOf(StandardOxeMotion)
        var angle: State<Float>? = null
        compose.mainClock.autoAdvance = false
        compose.setContent {
            CompositionLocalProvider(LocalOxeMotion provides motion.value) {
                val current = workingAngle(state.value)
                SideEffect { angle = current }
            }
        }
        compose.mainClock.advanceTimeBy(64)
        val first = compose.runOnIdle { requireNotNull(angle).value }
        compose.mainClock.advanceTimeBy(StandardOxeMotion.durationSpin.toLong() / 4)
        compose.runOnIdle {
            assertTrue(requireNotNull(angle).value > first)
            motion.value = ReducedOxeMotion
        }
        compose.mainClock.advanceTimeByFrame()
        compose.runOnIdle {
            assertNull(angle)
            motion.value = StandardOxeMotion
            state.value = AgentState.NEEDS_YOU
        }
        compose.mainClock.advanceTimeByFrame()
        compose.runOnIdle { assertNull(angle) }
    }
}
