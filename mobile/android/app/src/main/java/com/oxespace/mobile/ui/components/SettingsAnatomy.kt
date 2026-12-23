package com.oxespace.mobile.ui.components

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType

/*
 * 1.5.0 F10 CR-A42b-2 (M8, M6). Tests: ScreensMatchHandoffTest, the Settings and Terminal goldens.
 * Design: #627 HANDOFF-MOBILE.md: SettingsRow, OxeSwitch (48 dp target) and Segmented, the Settings anatomy; the
 * terminal's "View" (Screen · Conversation) is the same Segmented. 1.5.2 A13 (MOB-3): SettingsCard, the seven cards.
 */

/** One choice among a few, all visible: each option is a 48 dp tab in one borderless tonal pill track. */
@Composable
fun Segmented(
    options: List<String>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    adaptive: Boolean = false,
) {
    if (adaptive) {
        AdaptiveSegments(options, selected, onSelect, modifier)
        return
    }
    val colors = Oxe.colors
    val pill = RoundedCornerShape(OxeRadius.full)
    Row(
        modifier.fillMaxWidth().clip(pill).background(colors.surfaceSunken).padding(OxeSpace.space1).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
    ) {
        options.forEachIndexed { i, label ->
            val on = i == selected
            Box(
                Modifier.weight(1f).heightIn(min = 48.dp).clip(pill)
                    .background(if (on) colors.surfaceRaised else Color.Transparent)
                    .selectable(selected = on, role = Role.Tab) { onSelect(i) }
                    .padding(horizontal = OxeSpace.space2),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = if (on) OxeType.weightSemibold else null),
                    color = if (on) colors.textPrimary else colors.textSecondary,
                    textAlign = TextAlign.Center,
                    // A13: at the largest system font a label takes a second line instead of an ellipsis.
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** Keep a single tab group. Stack its labels when the longest one cannot fit a shared slot. */
@Composable
private fun AdaptiveSegments(options: List<String>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier) {
    val c = Oxe.colors
    val style = MaterialTheme.typography.labelLarge.copy(fontWeight = OxeType.weightSemibold)
    val measurer = rememberTextMeasurer()
    val gap = OxeSpace.space1
    val padding = OxeSpace.space2
    val longest = options.maxOfOrNull { measurer.measure(it, style = style, softWrap = false).size.width } ?: 0
    val slot = maxOf(48.dp, with(LocalDensity.current) { longest.toDp() } + padding * 2)
    val shape = RoundedCornerShape(OxeRadius.lg)
    BoxWithConstraints(modifier.fillMaxWidth().background(c.surfaceSunken, shape).padding(gap).selectableGroup()) {
        @Composable
        fun Segment(index: Int, size: Modifier) {
            val active = index == selected
            Box(
                size.heightIn(min = 48.dp).clip(shape)
                    .then(if (active) Modifier.background(c.surfaceRaised).border(1.dp, c.textAccent, shape) else Modifier)
                    .selectable(selected = active, role = Role.Tab) { onSelect(index) }
                    .padding(horizontal = padding, vertical = OxeSpace.space1),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    options[index], style = if (active) style else MaterialTheme.typography.labelLarge,
                    color = if (active) c.textPrimary else c.textSecondary, textAlign = TextAlign.Center,
                )
            }
        }
        if (maxWidth >= slot * options.size + gap * (options.size - 1)) {
            Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                options.indices.forEach { Segment(it, Modifier.weight(1f)) }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(gap)) {
                options.indices.forEach { Segment(it, Modifier.fillMaxWidth()) }
            }
        }
    }
}

/** The app's switch: a 48 dp target around a 44 × 26 dp track; the accent when on. Its row carries the toggle. */
@Composable
fun OxeSwitch(checked: Boolean, modifier: Modifier = Modifier) {
    val colors = Oxe.colors
    val knob by animateDpAsState(if (checked) 20.dp else 2.dp, animationSpec = tween(Oxe.motion.durationFast), label = "switch")
    Box(modifier.size(width = 48.dp, height = 48.dp), contentAlignment = Alignment.Center) {
        Box(
            Modifier.size(width = 44.dp, height = 26.dp).clip(CircleShape)
                .background(if (checked) colors.accent else colors.surfaceSunken)
                .border(1.dp, if (checked) colors.textAccent else colors.borderControl, CircleShape),
        ) {
            Box(
                Modifier.offset { IntOffset(knob.roundToPx(), 2.dp.roundToPx()) }.size(22.dp).clip(CircleShape)
                    .background(if (checked) colors.textOnAccent else colors.textSecondary),
            )
        }
    }
}

/**
 * A settings row: [leading] (an icon), title, optional text, and [trailing] at its end (an OxeSwitch, a value, a
 * chevron). With [checked] the whole row is the toggle (one target, read as a switch by TalkBack).
 */
@Composable
fun SettingsRow(
    title: String,
    modifier: Modifier = Modifier,
    text: String? = null,
    checked: Boolean? = null,
    onCheckedChange: ((Boolean) -> Unit)? = null,
    leading: (@Composable () -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
) {
    val colors = Oxe.colors
    // The switch already reserves a full 48 dp target inside a short notification row.
    val inset = if (checked != null && text == null) OxeSpace.space0_5 else OxeSpace.space2
    val toggle = if (checked != null && onCheckedChange != null) Modifier.toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange) else Modifier
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).then(toggle).padding(horizontal = OxeSpace.space4, vertical = inset),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3),
    ) {
        leading?.invoke()
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space0_5)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = colors.textPrimary)
            text?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary) }
        }
        trailing()
    }
}

/**
 * 1.5.2 A13 (MOB-3): one Settings card, a raised rounded surface. With [title] it opens with its [icon] and the title
 * as a heading (TalkBack); the rows inside keep their own padding.
 */
@Composable
fun SettingsCard(modifier: Modifier = Modifier, title: String? = null, icon: ImageVector? = null, content: @Composable ColumnScope.() -> Unit) {
    val colors = Oxe.colors
    val shape = RoundedCornerShape(OxeRadius.xl)
    Column(modifier.fillMaxWidth().clip(shape).background(colors.surfaceRaised).border(1.dp, colors.borderDefault, shape)) {
        if (title != null) {
            Row(
                Modifier.fillMaxWidth().padding(start = OxeSpace.space4, end = OxeSpace.space4, top = OxeSpace.space2, bottom = OxeSpace.space1),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
            ) {
                icon?.let {
                    Box(
                        Modifier.size(26.dp).background(colors.fillSelected, RoundedCornerShape(OxeRadius.md)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(it, contentDescription = null, tint = colors.textAccent, modifier = Modifier.size(18.dp))
                    }
                }
                Text(title, style = MaterialTheme.typography.titleMedium, color = colors.textPrimary, modifier = Modifier.semantics { heading() })
            }
        }
        content()
    }
}

/** Whisper-quiet hairline divider between rows inside a [SettingsCard]. */
@Composable
fun SettingsDivider(modifier: Modifier = Modifier) {
    Box(
        modifier
            .fillMaxWidth()
            .padding(horizontal = OxeSpace.space4)
            .height(1.dp)
            .background(Oxe.colors.borderDefault),
    )
}
