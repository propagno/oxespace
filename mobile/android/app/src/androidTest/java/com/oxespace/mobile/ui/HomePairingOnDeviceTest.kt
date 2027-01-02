package com.oxespace.mobile.ui

import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.pairing.PairingState
import com.oxespace.mobile.session.DesktopStatus
import com.oxespace.mobile.ui.live.LocalClock
import com.oxespace.mobile.ui.pairing.PairingScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HomePairingOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun theGuideWaitsForAnExplicitScanAndHonorsBack() {
        var scans = 0
        val resources = compose.activity.resources
        compose.setContent {
            OxeTheme { HomeScreen(DesktopStatus.Unpaired(), { scans++ }, {}, { true }, {}) }
        }
        fun tap(label: Int) = compose.onNodeWithText(resources.getString(label)).performScrollTo().performClick()
        tap(R.string.home_pair)
        compose.onNodeWithText(resources.getString(R.string.home_guide_computer)).assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(0, scans)
            compose.activity.onBackPressedDispatcher.onBackPressed()
        }
        tap(R.string.home_pair)
        compose.runOnIdle { assertEquals(0, scans) }
        tap(R.string.home_scan)
        compose.runOnIdle { assertEquals(1, scans) }
    }

    @Test
    fun verificationIsOneAnnouncementAndDisappearsAtExpiry() {
        val resources = compose.activity.resources
        val spoken = resources.getString(R.string.pairing_verification_description, "W 8 T 5 C Y")
        val state = PairingState.Waiting("Studio", "W8T5CY", 90_000)
        var now = 10_000L
        val clock = { now }
        var retries = 0
        compose.setContent {
            val large = Density(LocalDensity.current.density, fontScale = 2f)
            CompositionLocalProvider(LocalClock provides clock, LocalDensity provides large) {
                OxeTheme {
                    Box(Modifier.fillMaxSize()) {
                        Box(Modifier.width(320.dp).testTag("compact")) {
                            PairingScreen(state, { retries++ }, {}) {}
                        }
                    }
                }
            }
        }
        compose.onNodeWithTag("compact").assertWidthIsEqualTo(320.dp)
        compose.onNodeWithContentDescription(spoken).performScrollTo().assertIsDisplayed()
        compose.runOnIdle {
            assertFalse(compose.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
            now = 90_000L
        }
        compose.mainClock.advanceTimeBy(1_100)
        compose.onNodeWithContentDescription(spoken).assertDoesNotExist()
        compose.onNodeWithText(resources.getString(R.string.pairing_scan_again)).performScrollTo().performClick()
        compose.runOnIdle { assertEquals(1, retries) }
    }
}
