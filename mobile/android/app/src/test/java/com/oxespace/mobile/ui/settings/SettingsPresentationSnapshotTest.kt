package com.oxespace.mobile.ui.settings

import androidx.compose.ui.res.stringResource
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.accessibility.AccessibilityRenderExtension
import com.android.resources.NightMode
import com.oxespace.mobile.R
import com.oxespace.mobile.notify.AlertKind
import com.oxespace.mobile.settings.PhonePreferences
import com.oxespace.mobile.settings.PreferenceStore
import com.oxespace.mobile.settings.ThemeChoice
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class SettingsPresentationSnapshotTest(private val night: Boolean, private val locale: String, private val large: Boolean) {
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

    private fun shot(
        name: String,
        page: SettingsDestination,
        paired: Boolean = true,
        allowAlerts: Boolean = true,
        vpn: Boolean = false,
        scheme: OxeColorSchemeId = OxeColorSchemeId.MANDACARU,
    ) {
        val prefs = PhonePreferences(object : PreferenceStore {
            private val values = mutableMapOf<String, String>()
            override fun getString(key: String) = values[key]
            override fun putString(key: String, value: String) { values[key] = value }
        }).apply {
            if (vpn) connectOverVpn = true
            if (page == SettingsDestination.PALETTE) theme = if (night) ThemeChoice.DARK else ThemeChoice.LIGHT
            colorScheme = scheme
            setAlertsEnabled(AlertKind.DONE, false)
        }
        paparazzi.snapshot(name) {
            OxeTheme(darkTheme = night, colorScheme = prefs.colorScheme) {
                SettingsScreen(
                    preferences = prefs,
                    computer = if (paired) "Studio" else null,
                    connection = if (paired) stringResource(R.string.live_connected_hint) else null,
                    version = "1.6.26",
                    onEnterAddress = if (paired) ({}) else null,
                    onUnpair = if (paired) ({}) else null,
                    notificationsAllowed = { allowAlerts },
                    initialDestination = page,
                    onBack = {},
                )
            }
        }
    }

    @Test
    fun overview() {
        shot("unpaired", SettingsDestination.TOP, paired = false)
        shot("paired", SettingsDestination.TOP)
        shot("blocked", SettingsDestination.TOP, paired = false, allowAlerts = false)
    }

    @Test
    fun preferences() {
        shot("typing", SettingsDestination.TYPING)
        for (scheme in OxeColorSchemeId.entries) {
            shot(scheme.name.lowercase(), SettingsDestination.PALETTE, scheme = scheme)
        }
    }

    @Test
    fun connection() {
        shot("no-desktop", SettingsDestination.CANT_CONNECT, paired = false)
        shot("direct", SettingsDestination.CANT_CONNECT)
        shot("vpn", SettingsDestination.CANT_CONNECT, vpn = true)
    }
}
