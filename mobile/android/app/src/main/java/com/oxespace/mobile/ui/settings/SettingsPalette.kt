package com.oxespace.mobile.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.R
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.OxeColors
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType
import com.oxespace.mobile.ui.theme.oxeColorsFor

private val PALETTE_ORDER = listOf(
    OxeColorSchemeId.MANDACARU,
    OxeColorSchemeId.XINGO,
    OxeColorSchemeId.TERRACOTA,
    OxeColorSchemeId.ATALAIA,
    OxeColorSchemeId.XILOGRAVURA,
    OxeColorSchemeId.DEFAULT,
)

internal fun schemeLabel(scheme: OxeColorSchemeId): Int = when (scheme) {
    OxeColorSchemeId.MANDACARU -> R.string.settings_theme_scheme_mandacaru
    OxeColorSchemeId.XINGO -> R.string.settings_theme_scheme_xingo
    OxeColorSchemeId.TERRACOTA -> R.string.settings_theme_scheme_terracota
    OxeColorSchemeId.ATALAIA -> R.string.settings_theme_scheme_atalaia
    OxeColorSchemeId.XILOGRAVURA -> R.string.settings_theme_scheme_xilogravura
    OxeColorSchemeId.DEFAULT -> R.string.settings_theme_scheme_default
}


/** Decorative samples of the accent, sun and ink. The label and radio state carry the meaning. */
@Composable
internal fun PaletteSwatch(preview: OxeColors) {
    Row(horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
        for (color in listOf(preview.accent, preview.brandSun, preview.textPrimary)) {
            Box(Modifier.size(14.dp).background(color, CircleShape))
        }
    }
}

@Composable
internal fun SergipePalettePicker(
    selected: OxeColorSchemeId,
    darkPreview: Boolean,
    onSelect: (OxeColorSchemeId) -> Unit,
) {
    val c = Oxe.colors
    val haptic = LocalHapticFeedback.current
    val style = MaterialTheme.typography.labelLarge.copy(fontWeight = OxeType.weightSemibold)
    val labels = PALETTE_ORDER.map { stringResource(schemeLabel(it)) }
    val measure = rememberTextMeasurer()
    val longest = labels.maxOf { measure.measure(it, style = style, softWrap = false).size.width }
    val minimum = maxOf(90.dp, with(LocalDensity.current) { longest.toDp() }) + OxeSpace.space3 * 2
    val gap = OxeSpace.space2
    val shape = RoundedCornerShape(OxeRadius.lg)
    BoxWithConstraints(Modifier.fillMaxWidth().padding(OxeSpace.space3).selectableGroup()) {
        val columns = if (maxWidth >= minimum * 2 + gap) 2 else 1
        Column(verticalArrangement = Arrangement.spacedBy(gap)) {
            for (line in PALETTE_ORDER.indices.chunked(columns)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                    for (index in line) {
                        val scheme = PALETTE_ORDER[index]
                        val active = scheme == selected
                        Column(
                            Modifier.weight(1f).heightIn(min = 48.dp)
                                .clip(shape)
                                .background(if (active) c.fillSelected else c.surfaceRaised)
                                .border(if (active) 2.dp else 1.dp, if (active) c.textAccent else c.borderControl, shape)
                                .selectable(selected = active, role = Role.RadioButton) {
                                    if (!active) {
                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                        onSelect(scheme)
                                    }
                                }
                                .padding(OxeSpace.space3),
                            verticalArrangement = Arrangement.spacedBy(gap),
                        ) {
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = 18.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                PaletteSwatch(oxeColorsFor(scheme, darkPreview))
                                if (active) Icon(OxeIcons.Check, null, Modifier.size(18.dp), tint = c.textAccent)
                            }
                            Text(labels[index], style = style, color = c.textPrimary)
                        }
                    }
                }
            }
        }
    }
}
