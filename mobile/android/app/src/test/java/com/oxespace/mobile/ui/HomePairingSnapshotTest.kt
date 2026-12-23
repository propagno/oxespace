package com.oxespace.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.accessibility.AccessibilityRenderExtension
import com.android.resources.Density
import com.android.resources.NightMode
import com.oxespace.mobile.pairing.PairingFailure
import com.oxespace.mobile.pairing.PairingState
import com.oxespace.mobile.protocol.pairing.PairingQrProblem
import com.oxespace.mobile.session.DesktopStatus
import com.oxespace.mobile.ui.live.LocalClock
import com.oxespace.mobile.ui.pairing.PairingScreen
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class HomePairingSnapshotTest(private val night: Boolean, private val locale: String, private val large: Boolean) {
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

    private fun homeState(name: String, state: DesktopStatus) = shot(name) {
        HomeScreen(state, {}, {}, { true }, {})
    }

    @Test
    fun home() {
        shot("guide") {
            Column(
                Modifier.fillMaxSize().background(Oxe.colors.surfaceCanvas).verticalScroll(rememberScrollState())
                    .padding(horizontal = OxeSpace.space6, vertical = OxeSpace.space5),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space5),
            ) { PairingGuide({}, {}, {}) }
        }
        homeState("reconnecting", DesktopStatus.Reconnecting(Samples.desktop))
        homeState("connected", DesktopStatus.Connected(Samples.desktop, "Studio"))
        homeState("not-accepted", DesktopStatus.NotAccepted(Samples.desktop))
        homeState("long-name", DesktopStatus.Connecting(Samples.desktop.copy(desktopName = "Design and accessibility workstation")))
        if (!large) return // Existing default-scale states live in ScreensSnapshotTest.
        homeState("unpaired", DesktopStatus.Unpaired())
        homeState("revoked", DesktopStatus.Unpaired(revokedFrom = "Studio", revoked = true))
        homeState("lapsed", DesktopStatus.Unpaired(revokedFrom = "Studio", revoked = true, lapsed = true))
        homeState("connecting", DesktopStatus.Connecting(Samples.desktop))
        homeState("unreachable", DesktopStatus.Unreachable(Samples.desktop, 8_000))
        homeState("offline", DesktopStatus.OffNetwork(Samples.desktop))
        homeState("incompatible", DesktopStatus.Incompatible(Samples.desktop))
    }

    private fun capture(name: String, state: PairingState) = shot(name) {
        PairingScreen(state, {}, {}) { Box(it.background(Oxe.colors.surfaceInverse)) }
    }

    @Test
    fun pairing() {
        capture("countdown", PairingState.Waiting("Studio", "28T5CY", Samples.clock() + 89_000))
        capture("expired", PairingState.Waiting("Studio", "28T5CY", Samples.clock()))
        capture("pending", PairingState.Waiting("Studio", ""))
        if (!large) return
        capture("scanning", PairingState.Scanning)
        capture("contacting", PairingState.Contacting("Studio"))
        capture("waiting", PairingState.Waiting("Studio", "28T5CY"))
        capture("paired", PairingState.Paired(Samples.desktop))
        for (ask in listOf(LocalNetworkAsk.NOT_ASKED, LocalNetworkAsk.DENIED)) {
            shot(if (ask == LocalNetworkAsk.NOT_ASKED) "local-network-ask" else "local-network-denied") {
                PairingScreen(PairingState.AskingLocalNetwork("Studio"), {}, {}) { LocalNetworkPrompt(ask, {}, {}, it) }
            }
        }
    }

    @Test
    fun problems() {
        for (problem in PairingQrProblem.entries) {
            if (large || problem != PairingQrProblem.PUBLIC_HOST) {
                capture("qr-" + problem.name.lowercase(), PairingState.BadCode(problem))
            }
        }
        val existing = setOf(
            PairingFailure.WRONG_CERTIFICATE, PairingFailure.UNREACHABLE, PairingFailure.TIMED_OUT,
            PairingFailure.REFUSED_BY_COMPUTER, PairingFailure.LOCAL_NETWORK_BLOCKED,
        )
        for (failure in PairingFailure.entries) {
            if (large || failure !in existing) capture("failure-" + failure.name.lowercase(), PairingState.Failed(failure))
        }
    }
}

/** Configure the device width itself so parent constraints cannot widen the 320 dp fixture. */
@RunWith(Parameterized::class)
class CompactPairingSnapshotTest(private val night: Boolean, private val locale: String, private val large: Boolean) {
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
            density = Density.MEDIUM,
            screenWidth = 320,
            screenHeight = 900,
            fontScale = if (large) 2f else 1f,
        ),
        renderExtensions = if (large) setOf(AccessibilityRenderExtension()) else emptySet(),
        theme = "android:Theme.Material.NoActionBar",
        maxPercentDifference = 0.1,
    )

    private fun shot(name: String, content: @Composable () -> Unit) = paparazzi.snapshot(name) {
        OxeTheme(darkTheme = night) { CompositionLocalProvider(LocalClock provides Samples.clock) { content() } }
    }

    @Test
    fun pairing() {
        shot("narrow") {
            PairingScreen(PairingState.Waiting("Studio", "W8T5CY"), {}, {}) {}
        }
    }
}
