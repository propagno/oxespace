package com.oxespace.mobile.ui

import com.oxespace.mobile.approval.Presence
import com.oxespace.mobile.approval.PresenceGate
import android.app.LocaleManager
import android.content.res.Resources
import android.os.Build
import android.os.LocaleList
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.oxespace.mobile.MainActivity
import com.oxespace.mobile.R
import com.oxespace.mobile.pairing.PairingState
import com.oxespace.mobile.protocol.RemotePane
import com.oxespace.mobile.protocol.RemotePendingRequest
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.protocol.live.TerminalBuffer
import com.oxespace.mobile.session.DesktopStatus
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.live.RequestScreen
import com.oxespace.mobile.ui.live.TerminalScreen
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.pairing.PairingScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Screen recording and per-app language on a device. */
@RunWith(AndroidJUnit4::class)
class SecureAndLanguageOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val commands = LiveStreams().commands
    private val request = RemotePendingRequest(
        threadId = "t-1", workspaceId = "w", threadTitle = "Fix login", requestId = "r-1", generation = 1,
        kind = "approval", title = "Delete the build output", command = "rm -rf dist", decisions = listOf("accept", "decline"),
        answerable = true, createdAt = 1,
    )

    private enum class Shown { HOME, LIVE_THREADS, REQUEST, REQUESTS_TAB, THREAD, TERMINAL, SCANNING, VERIFICATION }

    private var shown by mutableStateOf(Shown.HOME)

    private fun secure(): Boolean {
        compose.waitForIdle()
        return compose.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0
    }

    private fun showAll() = compose.setContent {
        OxeTheme {
            when (shown) {
                Shown.HOME -> HomeScreen(DesktopStatus.Unpaired(), {}, {}, { true }, {})
                Shown.LIVE_THREADS -> LiveHome("Studio", null, LiveRepository(), {}, {}, {}, {}, {}, initialTab = LiveTab.THREADS)
                Shown.REQUEST -> RequestScreen(request, commands) {}
                Shown.REQUESTS_TAB -> LiveHome("Studio", null, LiveRepository(), {}, {}, {}, {}, {}, initialTab = LiveTab.REQUESTS)
                Shown.THREAD -> ThreadScreen("t-1", Watched(ThreadTimeline()), commands, PresenceGate { _, _ -> Presence.CONFIRMED }, connected = true) {}
                Shown.TERMINAL -> TerminalScreen(RemotePane("p-1", "zsh", "terminal", phoneWrite = false), Watched(TerminalBuffer()), commands, PresenceGate { _, _ -> Presence.CONFIRMED }) {}
                Shown.SCANNING -> PairingScreen(PairingState.Scanning, {}, {}) {}
                Shown.VERIFICATION -> PairingScreen(PairingState.Waiting("Studio", "28T5CY"), {}, {}) {}
            }
        }
    }

    @Test
    fun allScreensAllowRecordingWithoutDeveloperExtras() {
        showAll()
        for (screen in Shown.entries) {
            shown = screen
            assertFalse("$screen must allow user-initiated recording", secure())
        }
    }

    @Test
    fun theAppsLanguageChangesWithoutTheSystems() {
        assumeTrue("per-app language is Android 13+", Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val locales = context.getSystemService(LocaleManager::class.java)
        val system = Resources.getSystem().configuration.locales.toLanguageTags()
        try {
            locales.applicationLocales = LocaleList.forLanguageTags("pt-BR")
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { assertEquals("Seu computador no bolso", it.getString(R.string.home_title)) }
            }
            locales.applicationLocales = LocaleList.forLanguageTags("en")
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { assertEquals("Your desktop, in your pocket", it.getString(R.string.home_title)) }
            }
            assertEquals("the system's language is untouched", system, Resources.getSystem().configuration.locales.toLanguageTags())
        } finally {
            locales.applicationLocales = LocaleList.getEmptyLocaleList()
        }
    }
}
