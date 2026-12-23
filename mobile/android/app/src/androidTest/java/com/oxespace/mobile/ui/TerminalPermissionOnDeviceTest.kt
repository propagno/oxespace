package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.Presence
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.RemotePane
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.live.PANE_HIDDEN_REASON
import com.oxespace.mobile.protocol.live.TerminalBuffer
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.TerminalScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TerminalPermissionOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun withdrawingWriteRemovesTheEditorAndHidingThePaneDismissesItsSheet() {
        val pane = RemotePane("p-1", "Build log", "terminal", phoneWrite = false)
        val writable = mutableStateOf(false)
        val watched = Watched(TerminalBuffer())
        val commands = LiveStreams().commands
        var prompts = 0
        val presence = PresenceGate { _, _ -> prompts++; Presence.CONFIRMED }
        val resources = compose.activity.resources
        fun action(label: Int) = compose.onNode(hasContentDescription(resources.getString(label)) and hasClickAction())
        compose.setContent {
            OxeTheme {
                TerminalScreen(pane.copy(phoneWrite = writable.value), watched, commands, presence, computer = "Studio", imeVisible = false) {}
            }
        }
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.runOnIdle {
            assertEquals(0, prompts)
            writable.value = true
        }
        compose.onNode(hasSetTextAction()).performTextInput("draft")
        action(R.string.terminal_key_ctrl).performClick()
        action(R.string.terminal_key_ctrl_active).assertIsSelected()
        compose.runOnIdle { writable.value = false }
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNode(hasText("draft")).assertDoesNotExist()
        action(R.string.terminal_key_ctrl_active).assertDoesNotExist()
        compose.runOnIdle { assertEquals(1, prompts) }
        val options = action(R.string.terminal_text_size)
        options.performSemanticsAction(SemanticsActions.RequestFocus).assertIsFocused()
        options.performClick()
        action(R.string.terminal_close_options).performClick()
        options.assertIsFocused().performClick()
        action(R.string.terminal_close_options).assertIsDisplayed()
        compose.runOnIdle { watched.onEnded(RemoteErrorCode.NOT_FOUND, PANE_HIDDEN_REASON) }
        action(R.string.terminal_close_options).assertDoesNotExist()
        compose.onNode(hasText(pane.title)).assertDoesNotExist()
        compose.onNode(hasText(resources.getString(R.string.terminal_hidden_on_desktop, "Studio"))).assertIsDisplayed()
    }
}
