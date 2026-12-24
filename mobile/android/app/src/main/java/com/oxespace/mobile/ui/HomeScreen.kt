package com.oxespace.mobile.ui

import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.R
import com.oxespace.mobile.pairing.PairedDesktop
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.session.DesktopStatus
import com.oxespace.mobile.ui.components.ComputerCard
import com.oxespace.mobile.ui.components.Notice
import com.oxespace.mobile.ui.components.NoticeIntent
import com.oxespace.mobile.ui.components.OxeButton
import com.oxespace.mobile.ui.components.OxeButtonKind
import com.oxespace.mobile.ui.components.OxeCard
import com.oxespace.mobile.ui.components.OxeConfirmDialog
import com.oxespace.mobile.ui.components.OxeIconButton
import com.oxespace.mobile.ui.components.OxeStatusPill
import com.oxespace.mobile.ui.components.PairingIllustration
import com.oxespace.mobile.ui.components.OxeMark
import com.oxespace.mobile.ui.components.OxeTextField
import com.oxespace.mobile.ui.components.SergipeHorizonBackdrop
import com.oxespace.mobile.ui.components.Skeleton
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeTheme

/** Says what the app is for and offers pairing; once paired, shows the connection and what to do about it. */
@Composable
fun HomeScreen(
    status: DesktopStatus,
    onPair: () -> Unit,
    onRetry: () -> Unit,
    onManualHost: (String) -> Boolean,
    onUnpair: () -> Unit,
    onSettings: () -> Unit = {},
) {
    if (status is DesktopStatus.Unpaired) {
        var guide by rememberSaveable(status) { mutableStateOf(false) }
        BackHandler(enabled = guide) { guide = false }
        Surface(modifier = Modifier.fillMaxSize(), color = Oxe.colors.surfaceCanvas) {
            val introScroll = rememberScrollState()
            val guideScroll = rememberScrollState()
            Column(
                modifier = Modifier
                    .safeDrawingPadding()
                    .verticalScroll(if (guide) guideScroll else introScroll)
                    .padding(horizontal = OxeSpace.space6, vertical = OxeSpace.space5),
                verticalArrangement = Arrangement.spacedBy(OxeSpace.space5),
            ) {
                if (guide) {
                    PairingGuide(onBack = { guide = false }, onScan = { guide = false; onPair() }, onSettings = onSettings)
                } else {
                    Unpaired(status, onPair = { guide = true }, onSettings = onSettings)
                }
            }
        }
        return
    }
    when (status) {
        is DesktopStatus.Unpaired -> Unit
        is DesktopStatus.Connecting -> Paired(status.desktop, null, onRetry, onManualHost, onUnpair, onSettings, connecting = true)
        is DesktopStatus.Connected -> Paired(status.desktop, status.desktopName, onRetry, onManualHost, onUnpair, onSettings, connecting = false)
        is DesktopStatus.Reconnecting -> Paired(status.desktop, null, onRetry, onManualHost, onUnpair, onSettings, connecting = true, connectingText = R.string.home_status_reconnecting)
        is DesktopStatus.Unreachable -> Paired(status.desktop, null, onRetry, onManualHost, onUnpair, onSettings, problem = R.string.home_status_unreachable, retryInMs = status.retryInMs, offerWifi = true)
        is DesktopStatus.OffNetwork -> Paired(status.desktop, null, onRetry, onManualHost, onUnpair, onSettings, problem = R.string.home_status_off_network, offerWifi = true)
        is DesktopStatus.Incompatible -> Paired(status.desktop, null, onRetry, onManualHost, onUnpair, onSettings, problem = R.string.home_status_incompatible)
        // The desktop no longer accepts this key: unpairing is the way forward here, so it stays on the page.
        is DesktopStatus.NotAccepted -> Paired(status.desktop, null, onRetry, onManualHost, onUnpair, onSettings, problem = R.string.home_status_not_accepted, unpairOnPage = true)
    }
}

@Composable
private fun Unpaired(status: DesktopStatus.Unpaired, onPair: () -> Unit, onSettings: () -> Unit) {
    val colors = Oxe.colors
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
    ) {
        OxeMark(size = 30.dp)
        Text(stringResource(R.string.app_name), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, color = colors.textPrimary)
        OxeIconButton(icon = OxeIcons.Settings, contentDescription = stringResource(R.string.live_menu_settings), onClick = onSettings)
    }
    if (status.revoked) {
        val desktop = status.revokedFrom?.let { displaySafe(it) } ?: stringResource(R.string.home_unknown_desktop)
        Notice(
            intent = if (status.lapsed) NoticeIntent.WARNING else NoticeIntent.DANGER,
            title = if (status.lapsed) stringResource(R.string.home_lapsed) else stringResource(R.string.home_revoked, desktop),
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
    PairingIllustration()
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            stringResource(R.string.home_title),
            style = MaterialTheme.typography.headlineMedium,
            color = colors.textPrimary,
            textAlign = TextAlign.Center,
            modifier = Modifier.semantics { heading() },
        )
        Text(
            stringResource(R.string.home_body),
            style = MaterialTheme.typography.bodyLarge,
            color = colors.textSecondary,
            textAlign = TextAlign.Center,
        )
    }
    OxeButton(stringResource(R.string.home_pair), onClick = onPair, modifier = Modifier.fillMaxWidth())
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(OxeIcons.Lock, null, Modifier.size(16.dp), tint = colors.textSecondary)
        Text(stringResource(R.string.home_direct_connection), style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
    }
    SergipeHorizonBackdrop(scheme = Oxe.scheme)
}

/** Instructions only. Neither Android permission is requested from this screen. */
@Composable
internal fun PairingGuide(onBack: () -> Unit, onScan: () -> Unit, onSettings: () -> Unit) {
    val c = Oxe.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
        OxeIconButton(icon = OxeIcons.ArrowLeft, contentDescription = stringResource(R.string.pairing_back), onClick = onBack)
        Text(
            stringResource(R.string.pairing_title),
            style = MaterialTheme.typography.titleLarge,
            color = c.textPrimary,
            modifier = Modifier.weight(1f).semantics { heading() },
        )
    }
    PairingIllustration()
    OxeCard {
        GuideStep(OxeIcons.Monitor, stringResource(R.string.home_guide_computer), stringResource(R.string.home_guide_computer_body))
        HorizontalDivider(color = c.borderDefault)
        GuideStep(OxeIcons.Qr, stringResource(R.string.home_guide_phone), stringResource(R.string.home_guide_phone_body))
    }
    OxeButton(stringResource(R.string.home_scan), onScan, Modifier.fillMaxWidth())
    OxeButton(stringResource(R.string.live_menu_settings), onSettings, Modifier.fillMaxWidth(), OxeButtonKind.GHOST)
}

@Composable
private fun GuideStep(icon: ImageVector, title: String, body: String) {
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
            Icon(icon, null, Modifier.size(20.dp), tint = Oxe.colors.textAccent)
            Text(title, style = MaterialTheme.typography.titleMedium, color = Oxe.colors.textPrimary, modifier = Modifier.semantics { heading() })
        }
        Text(body, style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.textSecondary)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Paired(
    desktop: PairedDesktop,
    liveName: String?,
    onRetry: () -> Unit,
    onManualHost: (String) -> Boolean,
    onUnpair: () -> Unit,
    onSettings: () -> Unit,
    connecting: Boolean = false,
    connectingText: Int = R.string.home_status_connecting,
    problem: Int? = null,
    retryInMs: Long? = null,
    offerWifi: Boolean = false,
    unpairOnPage: Boolean = false,
) {
    val colors = Oxe.colors
    val name = (liveName ?: desktop.desktopName)?.let { displaySafe(it) } ?: stringResource(R.string.home_unknown_desktop)
    var askingAddress by rememberSaveable { mutableStateOf(false) }
    var confirmingUnpair by rememberSaveable { mutableStateOf(false) }
    var menu by rememberSaveable { mutableStateOf(false) }
    val context = LocalContext.current
    Scaffold(
        containerColor = colors.surfaceCanvas,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = colors.surfaceCanvas,
                    titleContentColor = colors.textPrimary,
                ),
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                        OxeMark(size = 30.dp)
                        Text(
                            stringResource(R.string.app_name),
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                },
                actions = {
                    // A8 (OXE-381): Settings from Home while the desktop isn't reached yet (or can't be).
                    OxeIconButton(
                        icon = OxeIcons.Settings,
                        contentDescription = stringResource(R.string.live_menu_settings),
                        onClick = onSettings,
                        modifier = Modifier.size(48.dp),
                    )
                    Box {
                        OxeIconButton(
                            icon = ImageVector.vectorResource(R.drawable.ic_more),
                            contentDescription = stringResource(R.string.live_menu),
                            onClick = { menu = true },
                        )
                        DropdownMenu(
                            expanded = menu,
                            onDismissRequest = { menu = false },
                            containerColor = colors.surfaceOverlay,
                        ) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.home_enter_address)) }, onClick = { menu = false; askingAddress = true })
                            DropdownMenuItem(text = { Text(stringResource(R.string.home_unpair)) }, onClick = { menu = false; confirmingUnpair = true })
                        }
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = OxeSpace.space6, vertical = OxeSpace.space5),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space5),
        ) {
            PairedBody(name, connecting, connectingText, problem, retryInMs, offerWifi, unpairOnPage, onRetry, onWifi = { context.startActivity(wifiSettings()) }, onAddress = { askingAddress = true }, onUnpair = { confirmingUnpair = true })
        }
    }
    if (askingAddress) AddressDialog(initial = desktop.manualHost.orEmpty(), onSave = onManualHost, onDismiss = { askingAddress = false })
    if (confirmingUnpair) UnpairDialog(name, onConfirm = { confirmingUnpair = false; onUnpair() }, onDismiss = { confirmingUnpair = false })
}

@Composable
private fun PairedBody(
    name: String,
    connecting: Boolean,
    connectingText: Int,
    problem: Int?,
    retryInMs: Long?,
    offerWifi: Boolean,
    unpairOnPage: Boolean,
    onRetry: () -> Unit,
    onWifi: () -> Unit,
    onAddress: () -> Unit,
    onUnpair: () -> Unit,
) {
    val colors = Oxe.colors
    if (!connecting) PairingIllustration()
    val title = when {
        problem != null -> stringResource(R.string.home_paired_title, name)
        connecting -> stringResource(connectingText, name)
        else -> stringResource(R.string.home_status_connected, name)
    }
    val detail = if (problem != null) stringResource(R.string.home_card_problem) else stringResource(R.string.home_direct_connection)
    ComputerCard(title, detail, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    if (connecting) OxeCard { Skeleton(lines = 2) }
    if (problem != null) {
        Notice(
            NoticeIntent.WARNING,
            title = stringResource(problem, name),
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
    if (problem == null && !connecting) {
        Text(
            stringResource(R.string.home_paired_body, name),
            style = MaterialTheme.typography.bodyLarge,
            color = colors.textSecondary,
        )
    }
    retryInMs?.let {
        val seconds = ((it + 999) / 1_000).toInt()
        OxeStatusPill(pluralStringResource(R.plurals.home_status_retry_in, seconds, seconds), OxeIcons.Clock)
    }
    if (problem != null && !unpairOnPage) {
        Spacer(Modifier.height(OxeSpace.space1))
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space2),
        ) {
            OxeButton(stringResource(R.string.home_retry), onClick = onRetry, modifier = Modifier.fillMaxWidth())
            if (offerWifi) OxeButton(stringResource(R.string.home_open_wifi), onClick = onWifi, modifier = Modifier.fillMaxWidth(), kind = OxeButtonKind.SECONDARY)
            OxeButton(
                text = stringResource(R.string.home_enter_address),
                onClick = onAddress,
                modifier = Modifier.fillMaxWidth(),
                kind = OxeButtonKind.GHOST,
            )
        }
    }
    if (unpairOnPage) {
        OxeButton(stringResource(R.string.home_unpair), onClick = onUnpair, modifier = Modifier.fillMaxWidth(), kind = OxeButtonKind.SECONDARY)
    }
}

/** The phone's Wi-Fi: the quick panel on Android 10+, the Wi-Fi settings page before. */
private fun wifiSettings(): Intent =
    Intent(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) Settings.Panel.ACTION_WIFI else Settings.ACTION_WIFI_SETTINGS)

/** Unpairing forgets the desktop and this phone's key for it; pairing again needs a new QR, so it asks first. */
@Composable
fun UnpairDialog(desktopName: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    OxeConfirmDialog(
        title = stringResource(R.string.home_unpair_confirm_title, desktopName),
        message = stringResource(R.string.home_unpair_confirm_body, desktopName),
        confirm = stringResource(R.string.home_unpair),
        dismiss = stringResource(R.string.home_cancel),
        onConfirm = onConfirm,
        onDismiss = onDismiss,
    )
}

@Composable
fun AddressDialog(initial: String, onSave: (String) -> Boolean, onDismiss: () -> Unit) {
    val colors = Oxe.colors
    var text by rememberSaveable { mutableStateOf(initial) }
    var invalid by rememberSaveable { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.surfaceOverlay,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        shape = RoundedCornerShape(OxeRadius.xl),
        title = { Text(stringResource(R.string.home_address_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space3)) {
                Text(stringResource(R.string.home_address_hint), style = MaterialTheme.typography.bodyMedium)
                OxeTextField(
                    value = text,
                    onValueChange = { text = it; invalid = false },
                    label = stringResource(R.string.home_address_title),
                    singleLine = true,
                    isError = invalid,
                    supportingText = if (invalid) stringResource(R.string.home_address_invalid) else null,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            OxeButton(
                text = stringResource(R.string.home_save),
                onClick = { if (onSave(text)) onDismiss() else invalid = true },
            )
        },
        dismissButton = {
            OxeButton(
                text = stringResource(R.string.home_cancel),
                onClick = onDismiss,
                kind = OxeButtonKind.GHOST,
            )
        },
    )
}

@Preview
@Composable
private fun HomeScreenPreview() {
    OxeTheme {
        HomeScreen(
            status = DesktopStatus.Unreachable(PairedDesktop("d", "192.168.0.12", 7443, "a".repeat(64), "Studio", "k"), retryInMs = 8_000),
            onPair = {}, onRetry = {}, onManualHost = { true }, onUnpair = {},
        )
    }
}
