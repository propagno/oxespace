package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.settings.PhonePreferences
import com.oxespace.mobile.settings.PreferenceStore
import com.oxespace.mobile.settings.ThemeChoice
import com.oxespace.mobile.ui.settings.SettingsScreen
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SettingsOnDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val prefs = PhonePreferences(object : PreferenceStore {
        private val values = mutableMapOf<String, String>()
        override fun getString(key: String) = values[key]
        override fun putString(key: String, value: String) { values[key] = value }
    })

    private fun row(id: Int) = compose.onNodeWithText(compose.activity.getString(id))

    @Test
    fun openingHelpNeverOptsInAndTheVpnSwitchFiresOncePerTap() {
        val changes = mutableListOf<Boolean>()
        compose.setContent {
            OxeTheme {
                SettingsScreen(prefs, onVpnChange = { changes.add(it) }, notificationsAllowed = { false }) {}
            }
        }
        row(R.string.settings_alerts_blocked).performScrollTo().assertIsDisplayed()
        row(R.string.settings_cant_connect_title).performScrollTo().performClick()
        row(R.string.home_enter_address).assertDoesNotExist()
        row(R.string.settings_cant_connect_vpn_title).assertIsOff()
        compose.runOnIdle {
            assertTrue(changes.isEmpty())
            assertFalse(prefs.connectOverVpn)
        }
        row(R.string.settings_cant_connect_vpn_title).performScrollTo().performClick().assertIsOn()
        compose.runOnIdle {
            assertTrue(prefs.connectOverVpn)
            compose.activity.onBackPressedDispatcher.onBackPressed()
        }
        row(R.string.settings_cant_connect_title).assertIsDisplayed().performClick()
        row(R.string.settings_cant_connect_vpn_title).performScrollTo().assertIsOn().performClick().assertIsOff()
        compose.runOnIdle {
            assertFalse(prefs.connectOverVpn)
            assertEquals(listOf(true, false), changes)
        }
    }

    @Test
    fun largeTextKeepsThePaletteAndTypingReachable() {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                OxeTheme { SettingsScreen(prefs) {} }
            }
        }
        row(R.string.settings_theme_dark).performScrollTo().performClick().assertIsSelected()
        row(R.string.settings_theme_palette_label).performScrollTo().performClick()
        row(R.string.settings_theme_scheme_xingo).performScrollTo().performClick().assertIsSelected()
        compose.runOnIdle {
            assertEquals(ThemeChoice.DARK, prefs.theme)
            assertEquals(OxeColorSchemeId.XINGO, prefs.colorScheme)
            assertFalse(prefs.connectOverVpn)
        }
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.settings_back)).performClick()
        row(R.string.settings_theme_scheme_xingo).assertIsDisplayed()
        row(R.string.settings_typing_title).performScrollTo().performClick()
        row(R.string.settings_text_preview).assertIsDisplayed()
        row(R.string.terminal_size_large).performScrollTo().assertIsDisplayed()
    }
}
