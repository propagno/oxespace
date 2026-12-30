package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ConversationEntryTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun vpnPermissionAndAnActiveVpnAreDifferentStates() {
        val active = androidx.compose.runtime.mutableStateOf(false)
        compose.setContent {
            OxeTheme {
                com.oxespace.mobile.ui.settings.CantConnectSettings(
                    connectOverVpn = true,
                    onEnterAddress = {},
                    onVpnCheckedChange = {},
                    vpnActive = active.value,
                )
            }
        }
        val missing = compose.activity.getString(R.string.settings_cant_connect_vpn_off)
        val detected = compose.activity.getString(R.string.settings_cant_connect_vpn_on)
        compose.onNodeWithText(missing).assertIsDisplayed()
        compose.runOnIdle { active.value = true }
        compose.onNodeWithText(missing).assertDoesNotExist()
        compose.onNodeWithText(detected).assertIsDisplayed()
    }

    @Test
    fun aDropKeepsTheConversationAndOffersConnectionHelp() {
        val live = LiveRepository()
        val activity = compose.activity
        live.threads.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
            """{"threads":[{"id":"t","workspaceId":"w","title":"Example","provider":"codex","status":"running","pendingRequests":0,"updatedAt":5}]}""",
        )))
        var opened = false
        val notice = activity.getString(R.string.home_status_off_network, "Studio")
        compose.setContent {
            OxeTheme {
                LiveHome("Studio", notice, live, {}, {}, {}, {}, {}, conversationFirst = true, onConnectionHelp = { opened = true })
            }
        }
        compose.onNodeWithText("Example").assertIsDisplayed()
        compose.onNodeWithText(notice).assertIsDisplayed()
        compose.onNodeWithText(activity.getString(R.string.live_agent_state_working)).assertDoesNotExist()
        compose.onNodeWithText(activity.getString(R.string.live_setup)).performClick()
        compose.runOnIdle { org.junit.Assert.assertTrue(opened) }
    }

    @Test
    fun requestsAndDrawerReturnToConversations() {
        val live = LiveRepository()
        val activity = compose.activity
        live.threads.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
            """{"threads":[{"id":"t","workspaceId":"w","title":"Demo 42","provider":"codex","status":"idle","pendingRequests":0,"updatedAt":5}]}""",
        )))
        compose.setContent {
            OxeTheme { LiveHome("Studio", null, live, {}, {}, {}, {}, {}, conversationFirst = true) }
        }
        fun tap(id: Int) = compose.onNode(hasContentDescription(activity.getString(id)) and hasClickAction()).performClick()
        fun back() = compose.runOnIdle { activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithText("Demo 42").assertIsDisplayed()
        tap(R.string.live_find_chat)
        compose.onNode(hasSetTextAction()).performTextInput("CoDeX")
        compose.onNodeWithText("Demo 42").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextReplacement("abc")
        compose.onNodeWithText(activity.getString(R.string.live_no_matches)).assertIsDisplayed()
        compose.onNodeWithText("Demo 42").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performTextReplacement("demo")
        compose.onNodeWithText("Demo 42").assertIsDisplayed()
        back()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        tap(R.string.live_tabs_requests)
        val waiting = activity.getString(R.string.request_refreshing)
        val caughtUp = activity.getString(R.string.live_caught_up)
        compose.onNodeWithText(waiting).assertIsDisplayed()
        compose.onNodeWithText(caughtUp).assertDoesNotExist()
        compose.runOnIdle {
            live.pendingRequests.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement("""{"requests":[]}""")))
        }
        compose.onNodeWithText(waiting).assertDoesNotExist()
        compose.onNodeWithText(activity.getString(R.string.live_caught_up)).assertIsDisplayed()
        back()
        compose.onNodeWithText("Demo 42").assertIsDisplayed()
        tap(R.string.live_navigation)
        compose.onNodeWithText(activity.getString(R.string.live_tabs_terminals)).assertIsDisplayed()
        back()
        compose.onNodeWithText("Demo 42").assertIsDisplayed()
    }
}
