package com.oxespace.mobile

import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import android.graphics.Color as AndroidColor
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.oxespace.mobile.approval.KeystorePresence
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.notify.NotificationTaps
import com.oxespace.mobile.notify.Notifications
import com.oxespace.mobile.pairing.PairLinkForHomologation
import com.oxespace.mobile.protocol.live.showsConversationToggle
import com.oxespace.mobile.pairing.PairedDesktop
import com.oxespace.mobile.pairing.PairingState
import com.oxespace.mobile.pairing.PairingViewModel
import com.oxespace.mobile.session.DesktopStatus
import com.oxespace.mobile.session.liveDestination
import com.oxespace.mobile.session.showConnectionWarning
import com.oxespace.mobile.session.SessionViewModel
import com.oxespace.mobile.ui.AddressDialog
import com.oxespace.mobile.ui.HomeScreen
import com.oxespace.mobile.ui.LocalNetworkAccess
import com.oxespace.mobile.ui.LocalNetworkGate
import com.oxespace.mobile.ui.LocalNetworkScreen
import com.oxespace.mobile.ui.live.AskForNotifications
import com.oxespace.mobile.ui.live.ChannelScreen
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.live.rememberLiveHomeState
import com.oxespace.mobile.ui.live.RequestScreen
import com.oxespace.mobile.ui.live.TerminalScreen
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.pairing.CameraWithPermission
import com.oxespace.mobile.ui.pairing.PairingScreen
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.OxeTheme
import com.oxespace.mobile.settings.PhonePreferences
import com.oxespace.mobile.settings.ThemeChoice
import com.oxespace.mobile.settings.darkThemeFor
import com.oxespace.mobile.ui.settings.SettingsDestination
import com.oxespace.mobile.ui.settings.SettingsScreen
import com.oxespace.mobile.protocol.pairing.LanAddress
import com.oxespace.mobile.ui.settings.SharedPreferenceStore
import com.oxespace.mobile.ui.settings.computerSubtitle

class MainActivity : ComponentActivity() {
    private val session: SessionViewModel by viewModels()
    private val pairing: PairingViewModel by viewModels()

    /** Where a tapped notification asked to go: a request (thread id, request id) or a conversation. */
    private var opening by mutableStateOf<Pair<String, String?>?>(null)

    /** Debug builds only: a pairing link handed over adb, scanned like a camera frame ([PairLinkForHomologation]). */
    private var pairLink by mutableStateOf<String?>(null)

    /** The phone's own settings (T-P1.7): SharedPreferences `phone-prefs`. */
    private val phonePrefs by lazy { getSharedPreferences(PHONE_PREFS, MODE_PRIVATE) }
    private val preferences by lazy { PhonePreferences(SharedPreferenceStore(phonePrefs)) }

    /** The theme & Sergipe palette the person chose; follows changes made on Settings at once. */
    private var theme by mutableStateOf(ThemeChoice.SYSTEM)
    private var colorScheme by mutableStateOf(OxeColorSchemeId.MANDACARU)
    private val themeListener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == null || key == "theme" || key == "color_scheme") {
            theme = preferences.theme
            colorScheme = preferences.colorScheme
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        theme = preferences.theme
        colorScheme = preferences.colorScheme
        phonePrefs.registerOnSharedPreferenceChangeListener(themeListener)
        enableEdgeToEdge()
        // Keep task previews private without blocking user-initiated screen recordings.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(false)
        readNotificationTap(intent)
        readPairLink(intent)
        setContent {
            val isDark = darkThemeFor(theme, isSystemInDarkTheme())
            // Sync system status/navigation bar icon contrast whenever the user toggles Light/Dark manually.
            DisposableEffect(isDark) {
                val style = if (isDark) {
                    SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                } else {
                    SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
                onDispose {}
            }
            OxeTheme(
                darkTheme = isDark,
                colorScheme = colorScheme,
            ) {
                var showPairing by rememberSaveable { mutableStateOf(false) }
                val status by session.status.collectAsStateWithLifecycle()
                val link = pairLink
                LaunchedEffect(link) {
                    if (link == null) return@LaunchedEffect
                    pairLink = null
                    // Only where the person could scan: an unpaired phone. The flow checks it as it checks a scan.
                    if (status is DesktopStatus.Unpaired) {
                        pairing.scanAgain()
                        showPairing = true
                        pairing.onScanned(link)
                    }
                }
                // Once connected, a drop keeps the person where they were and says so; the home is for before that.
                // Keep continuity in the current session only, never restore it after process death.
                val liveDesktop = status.liveDestination(session.continuity.previouslyConnected)
                // Android 17: without local network access no connection to the computer can even start.
                var localNetworkOk by remember { mutableStateOf(LocalNetworkAccess.granted(applicationContext)) }
                // A8 (OXE-381): Settings opened from Home, before any desktop is reached.
                var settingsOpen by rememberSaveable { mutableStateOf(false) }
                if (liveDesktop != null) settingsOpen = false
                when {
                    showPairing -> Pairing(onDone = { showPairing = false; session.start() }, onBack = { pairing.cancel(); showPairing = false })
                    status !is DesktopStatus.Unpaired && !localNetworkOk -> LocalNetworkScreen(onGranted = { localNetworkOk = true; session.retry() })
                    liveDesktop != null -> Live(liveDesktop, status)
                    settingsOpen -> {
                        BackHandler { settingsOpen = false }
                        SettingsScreen(
                            preferences,
                            version = BuildConfig.VERSION_NAME,
                            onVpnChange = { session.onVpnPreferenceChanged() },
                            vpnActive = session.onVpn.collectAsStateWithLifecycle().value,
                            notificationsAllowed = { Notifications(this@MainActivity).allowed() },
                            onBack = { settingsOpen = false },
                        )
                    }
                    else -> HomeScreen(
                        status = status,
                        onPair = {
                            pairing.scanAgain()
                            showPairing = true
                        },
                        onRetry = session::retry,
                        onManualHost = session::setManualHost,
                        onUnpair = session::unpair,
                        onSettings = { settingsOpen = true },
                    )
                }
            }
        }
    }

    @Composable
    private fun Pairing(onDone: () -> Unit, onBack: () -> Unit) {
        val state by pairing.state.collectAsStateWithLifecycle()
        BackHandler(onBack = onBack)
        // A15: already granted by the time the ask shows (a grant from the app's settings): go on at once.
        LaunchedEffect(state) {
            if (state is PairingState.AskingLocalNetwork && LocalNetworkAccess.granted(applicationContext)) pairing.onLocalNetworkGranted()
        }
        PairingScreen(
            state = state,
            onScanAgain = pairing::scanAgain,
            onDone = onDone,
            // A15 (MOB-1): the scan comes first; at step 2 the camera's area holds the local network ask, and the flow
            // goes on once Android grants it (onLocalNetworkGranted).
            camera = { modifier ->
                if (state is PairingState.AskingLocalNetwork) {
                    LocalNetworkGate(onGranted = pairing::onLocalNetworkGranted, modifier = modifier) { }
                } else {
                    CameraWithPermission(stringResource(R.string.pairing_camera_description), pairing::onScanned, modifier)
                }
            },
        )
    }

    /** The connected app: the live home, one conversation or one terminal at a time, with Back to return. */
    @Composable
    private fun Live(desktop: PairedDesktop, status: DesktopStatus) {
        val live = session.live
        // One window for the whole app: proving presence in a conversation also covers a terminal opened right after.
        val presence = remember { PresenceGate(KeystorePresence(applicationContext)) }
        var threadId by rememberSaveable { mutableStateOf<String?>(null) }
        var paneId by rememberSaveable { mutableStateOf<String?>(null) }
        var channelId by rememberSaveable { mutableStateOf<String?>(null) }
        var channelName by rememberSaveable { mutableStateOf<String?>(null) }
        var requestKey by rememberSaveable { mutableStateOf<String?>(null) }
        val requests by live.pendingRequests.items.collectAsStateWithLifecycle()
        val verified by live.pendingRequests.current.collectAsStateWithLifecycle()
        val available = status is DesktopStatus.Connected && verified != null
        // Keep the existing saveable draft only while a request covers this conversation.
        val conversation = androidx.compose.runtime.key(desktop.fingerprint, desktop.deviceId, threadId) {
            androidx.compose.runtime.saveable.rememberSaveableStateHolder()
        }
        var askingAddress by rememberSaveable { mutableStateOf(false) }
        var settingsOpen by rememberSaveable { mutableStateOf(false) }
        AskForNotifications()
        // A tapped notification: open its request or conversation, once.
        val tap = opening
        LaunchedEffect(tap) {
            if (tap != null) {
                val (thread, request) = tap
                if (request != null) requestKey = "$thread/$request" else threadId = thread
                opening = null
            }
        }
        val workspaces by live.workspaces.items.collectAsStateWithLifecycle()
        val name = (status as? DesktopStatus.Connected)?.desktopName ?: desktop.desktopName ?: stringResource(R.string.home_unknown_desktop)
        val retryVisible by session.continuity.showRetryNotice.collectAsStateWithLifecycle()
        val banner = when (status) {
            is DesktopStatus.Connecting -> stringResource(R.string.home_status_reconnecting, name)
            is DesktopStatus.Reconnecting -> stringResource(R.string.home_status_reconnecting, name)
            is DesktopStatus.Unreachable -> stringResource(R.string.home_status_unreachable, name)
            is DesktopStatus.OffNetwork -> stringResource(R.string.home_status_off_network, name)
            else -> null
        }

        // Navigation must be identical in the emulator and the installed app.
        val homeState = rememberLiveHomeState(LiveTab.THREADS)
        val vpnEndpoint = status is DesktopStatus.Connected && LanAddress.isCgnat(status.desktop.host)
        val connectionLabel = stringResource(if (vpnEndpoint) R.string.live_connected_vpn else R.string.live_connected_hint)
        var connectionHelp by rememberSaveable { mutableStateOf(false) }
        val positions = remember(desktop.fingerprint, desktop.deviceId) {
            com.oxespace.mobile.ui.live.ReaderPositions()
        }
        val openThread = threadId
        val openPane = paneId?.let { id -> workspaces.flatMap { it.panes }.firstOrNull { it.id == id } }
        val openRequest = requestKey
        when {
            settingsOpen -> {
                BackHandler { settingsOpen = false }
                SettingsScreen(
                    preferences,
                    computer = name,
                    initialDestination = if (connectionHelp) SettingsDestination.CANT_CONNECT else SettingsDestination.TOP,
                    // OXE-179: the OS and pairing date the desktop sent at sign-in; an older desktop sends neither.
                    connection = computerSubtitle(this@MainActivity, (status as? DesktopStatus.Connected)?.desktopOs, (status as? DesktopStatus.Connected)?.pairedAt, banner ?: connectionLabel, System.currentTimeMillis()),
                    version = BuildConfig.VERSION_NAME,
                    onEnterAddress = { settingsOpen = false; askingAddress = true },
                    onUnpair = { settingsOpen = false; session.unpair() },
                    onVpnChange = { session.onVpnPreferenceChanged() },
                    vpnActive = session.onVpn.collectAsStateWithLifecycle().value,
                    notificationsAllowed = { Notifications(this@MainActivity).allowed() },
                    onBack = { settingsOpen = false },
                )
            }
            openRequest != null -> {
                BackHandler { requestKey = null }
                // The request as it is now; null once answered elsewhere, and the screen says so.
                val current = (verified ?: requests).firstOrNull { "${it.threadId}/${it.requestId}" == openRequest }
                val threadList by live.threads.threads.collectAsStateWithLifecycle()
                androidx.compose.runtime.key(openRequest, current?.generation) {
                    RequestScreen(
                        current,
                        live.streams.commands,
                        provider = current?.let { r -> threadList.firstOrNull { it.id == r.threadId }?.provider },
                        workspaceName = current?.let { r -> workspaces.firstOrNull { it.id == r.workspaceId }?.name },
                        verified = available,
                        onBack = { requestKey = null },
                    )
                }
            }
            openThread != null -> {
                val watched = live.openThread(openThread)
                DisposableEffect(openThread) { onDispose { live.closeThread(openThread) } }
                BackHandler { threadId = null }
                val threads by live.threads.threads.collectAsStateWithLifecycle()
                conversation.SaveableStateProvider(openThread) {
                    ThreadScreen(
                        openThread, watched, live.streams.commands, presence, connected = status is DesktopStatus.Connected,
                        knownTitle = threads.firstOrNull { it.id == openThread }?.title,
                        pending = verified.orEmpty().filter { it.threadId == openThread },
                        onOpenRequest = { requestKey = "$openThread/$it" },
                        positions = positions,
                        onBack = { threadId = null },
                    )
                }
            }
            channelId != null -> {
                val openChannel = channelId!!
                val store = remember(openChannel) { live.openChannel(openChannel) }
                DisposableEffect(openChannel) { onDispose { live.closeChannel(openChannel) } }
                BackHandler { channelId = null }
                ChannelScreen(store, knownName = channelName, desktopName = name, onBack = { channelId = null })
            }
            openPane != null -> {
                val watched = live.openTerminal(openPane.id)
                // A46: the pane agent's conversation, followed only when the desktop says the pane has one.
                val talks = showsConversationToggle(openPane)
                val conversation = remember(openPane.id, talks) { if (talks) live.openPaneConversation(openPane.id) else null }
                DisposableEffect(openPane.id) {
                    onDispose {
                        live.closeTerminal(openPane.id)
                        live.closePaneConversation(openPane.id)
                        live.terminalSize.release(openPane.id)
                    }
                }
                BackHandler { paneId = null }
                TerminalScreen(openPane, watched, live.streams.commands, presence, conversation = conversation, computer = name, sizing = live.terminalSize, onBack = { paneId = null })
            }
            else -> LiveHome(
                homeState = homeState,
                conversationFirst = true,
                connectionLabel = connectionLabel,
                onConnectionHelp = { connectionHelp = true; settingsOpen = true },
                desktopName = name,
                banner = banner,
                showWarning = status.showConnectionWarning(retryVisible),
                live = live,
                onOpenThread = { threadId = it },
                onOpenRequest = { requestKey = "${it.threadId}/${it.requestId}" },
                onOpenTerminal = { paneId = it.id },
                onOpenChannel = { channelName = it.name; channelId = it.id },
                onEnterAddress = { askingAddress = true },
                onUnpair = session::unpair,
                onSettings = { connectionHelp = false; settingsOpen = true },
            )
        }
        if (askingAddress) AddressDialog(initial = desktop.manualHost.orEmpty(), onSave = session::setManualHost, onDismiss = { askingAddress = false })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readNotificationTap(intent)
        readPairLink(intent)
    }

    private fun readPairLink(intent: Intent?) {
        PairLinkForHomologation.read(BuildConfig.DEBUG, intent?.getStringExtra(PairLinkForHomologation.EXTRA))?.let { pairLink = it }
    }

    /** Only a tap on one of this app's notifications opens a conversation or request; see [NotificationTaps]. */
    private fun readNotificationTap(intent: Intent?) {
        val target = NotificationTaps.read(intent) ?: return
        opening = target.threadId to target.requestId
    }

    /** On screen the session runs here; in the background the foreground service keeps it. */
    override fun onStart() {
        super.onStart()
        session.onVisible()
    }

    override fun onStop() {
        session.onHidden()
        super.onStop()
    }

    override fun onDestroy() {
        phonePrefs.unregisterOnSharedPreferenceChangeListener(themeListener)
        super.onDestroy()
    }

    private companion object {
        const val PHONE_PREFS = "phone-prefs"
    }
}
