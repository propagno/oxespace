package com.oxespace.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.accessibility.AccessibilityRenderExtension
import com.android.resources.NightMode
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.OxeButton
import com.oxespace.mobile.ui.components.OxeButtonKind
import com.oxespace.mobile.ui.components.OxeChoiceRow
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.live.LocalClock
import com.oxespace.mobile.ui.live.RequestScreen
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** The existing full-screen references stay in ScreensSnapshotTest. Add missing states and large-text semantics. */
@RunWith(Parameterized::class)
class RequestPresentationSnapshotTest(private val night: Boolean, private val locale: String, private val large: Boolean) {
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
    fun queue() {
        fun queueShot(name: String, vararg entries: String) = shot(name) {
            LiveHome("Studio", null, F3Live.live(*entries), {}, {}, {}, {}, {}, initialTab = LiveTab.REQUESTS)
        }
        queueShot("empty")
        queueShot("approval", F3Live.APPROVAL)
        queueShot("critical", F3Live.CRITICAL)
        queueShot("question", F3Live.QUESTION)
        queueShot("truncated-question", F3Live.QUESTION.replace("\"answerable\":true", "\"answerable\":true,\"truncated\":true"))
    }

    @Test
    fun detail() {
        val approval = Samples.request()
        val question = Samples.request(risky = false)
        shot("truncated-approval") { RequestScreen(approval.copy(truncated = true), commands) {} }
        shot("truncated-question") { RequestScreen(question.copy(truncated = true), commands) {} }
        shot("high") { RequestScreen(approval.copy(risk = "high"), commands) {} }
        if (large) {
            shot("critical") { RequestScreen(approval, commands) {} }
            shot("question") { RequestScreen(question, commands) {} }
            shot("desktop-only") { RequestScreen(approval.copy(answerable = false), commands) {} }
            shot("gone") { RequestScreen(null, commands) {} }
            shot("hidden") { RequestScreen(approval.copy(command = "rm -rf ~/\u202Etxt.sh"), commands) {} }
        }
    }

    @Test
    fun controls() {
        shot("actions") {
            Group {
                OxeButton(stringResource(R.string.thread_review), {}, Modifier.fillMaxWidth())
                OxeButton(stringResource(R.string.request_decision_decline), {}, Modifier.fillMaxWidth(), OxeButtonKind.SECONDARY)
                OxeButton(stringResource(R.string.live_back), {}, Modifier.fillMaxWidth(), OxeButtonKind.GHOST)
                OxeButton(stringResource(R.string.home_unpair), {}, Modifier.fillMaxWidth(), OxeButtonKind.DANGER)
                OxeButton(stringResource(R.string.request_decision_accept), {}, Modifier.fillMaxWidth(), enabled = false)
            }
        }
        shot("choices") {
            Group {
                for (single in listOf(false, true)) for (picked in listOf(false, true)) {
                    OxeChoiceRow(if (picked) "Staging" else "Local", null, single, picked, {})
                }
            }
        }
        shot("warnings") {
            Group {
                Notice(NoticeIntent.DANGER, stringResource(R.string.request_risk_critical))
                Notice(NoticeIntent.WARNING, stringResource(R.string.request_truncated))
            }
        }
    }

    @Composable
    private fun Group(content: @Composable () -> Unit) {
        Column(
            Modifier.fillMaxWidth().background(Oxe.colors.surfaceCanvas).padding(OxeSpace.space4),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
        ) { content() }
    }
}
