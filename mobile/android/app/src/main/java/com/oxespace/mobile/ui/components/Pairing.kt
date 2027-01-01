package com.oxespace.mobile.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeFonts
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType
import com.oxespace.mobile.ui.theme.oxeColorsFor

/*
 * 1.5.0 F10 CR-A42b-2 (M2). Tests: ScreensMatchHandoffTest, the Pairing goldens.
 * Design: #627 HANDOFF-MOBILE.md: PairingStepper (four steps; done, now and failed), CodeBoxes (6 mono boxes,
 * two groups of three), Viewfinder (a dark square with corner guides, accent or warning when the code is wrong, and the
 * scan line).
 */

/**
 * Where a pairing stands: [current] is the step in progress (0-based); [failed] marks it as the one that failed.
 * 1.5.2 A14 (MOB-7): numbered circles, the done ones with a check; the whole row is one stop for TalkBack ("3/4: …").
 */
@Composable
fun PairingStepper(labels: List<String>, current: Int, modifier: Modifier = Modifier, failed: Boolean = false) {
    val colors = Oxe.colors
    // OXE-363 (A6): once paired (current = labels.size, every step done) the row still speaks its last step.
    val step = if (current >= labels.size) labels.lastIndex else current
    val spoken = labels.getOrNull(step)?.let { "${step + 1}/${labels.size}: $it" }.orEmpty()
    val type = MaterialTheme.typography
    val measure = rememberTextMeasurer()
    val circleSize = with(LocalDensity.current) { maxOf(30.dp, type.labelMedium.lineHeight.toDp() + 6.dp) }
    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .clearAndSetSemantics { contentDescription = spoken },
    ) {
        val labelStyle = type.labelSmall.copy(fontWeight = FontWeight.SemiBold)
        val slot = (constraints.maxWidth - with(LocalDensity.current) { OxeSpace.space1.roundToPx() } * (labels.size - 1)) / labels.size.coerceAtLeast(1)
        val fits = labels.all { measure.measure(it, style = labelStyle, softWrap = false).size.width <= slot }
        // The same four markers stay visible even when only the current label fits.
        if (labels.size > 1) {
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = circleSize / 2)
                    .semantics {},
            ) {
                val count = labels.size
                val slotWidth = size.width / count
                val circleRadius = (circleSize / 2).toPx()
                val gap = 6.dp.toPx()
                val stroke = 1.5.dp.toPx()
                for (i in 0 until count - 1) {
                    val startX = slotWidth * (i + 0.5f) + circleRadius + gap
                    val endX = slotWidth * (i + 1.5f) - circleRadius - gap
                    if (endX > startX) {
                        val completed = i < current
                        val trackColor = if (completed) {
                            colors.textAccent
                        } else {
                            colors.borderControl
                        }
                        drawLine(
                            color = trackColor,
                            start = Offset(startX, 0f),
                            end = Offset(endX, 0f),
                            strokeWidth = stroke,
                            cap = StrokeCap.Round,
                        )
                    }
                }
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1),
        ) {
            labels.forEachIndexed { i, label ->
                val done = i < current
                val now = i == current
                val fill = when {
                    now && failed -> colors.intentDangerBg
                    done -> colors.accent
                    now -> colors.fillSelected
                    else -> colors.surfaceRaised
                }
                val ring = when {
                    now && failed -> colors.intentDangerFg
                    done || now -> colors.textAccent
                    else -> colors.borderControl
                }
                val ringWidth = if (now && !failed) 1.5.dp else 1.dp
                val mark = when {
                    now && failed -> colors.intentDangerFg
                    done -> colors.textOnAccent
                    now -> colors.textPrimary
                    else -> colors.textSecondary
                }
                Column(
                    Modifier.weight(1f),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
                ) {
                    Box(
                        Modifier
                            .size(circleSize)
                            .background(fill, CircleShape)
                            .border(ringWidth, ring, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (done) {
                            Icon(OxeIcons.Check, contentDescription = null, tint = mark, modifier = Modifier.size(15.dp))
                        } else {
                            Text(
                                (i + 1).toString(),
                                style = MaterialTheme.typography.labelMedium.copy(
                                    fontWeight = FontWeight.SemiBold,
                                    fontFeatureSettings = "tnum",
                                ),
                                color = mark,
                            )
                        }
                    }
                    if (fits) Text(
                        label,
                        style = MaterialTheme.typography.labelSmall.copy(
                            fontWeight = if (now) FontWeight.SemiBold else FontWeight.Normal,
                        ),
                        color = when {
                            now && failed -> colors.intentDangerFg
                            now -> colors.textPrimary
                            done -> colors.textSecondary
                            else -> colors.textSecondary
                        },
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
        if (!fits && step in labels.indices) {
            Text(
                labels[step],
                Modifier.fillMaxWidth().padding(top = circleSize + OxeSpace.space2),
                style = type.labelMedium,
                color = if (failed) colors.intentDangerFg else colors.textPrimary,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** The verification code in six mono boxes, grouped 3 + 3, as the desktop shows it. */
@Composable
fun CodeBoxes(code: String, spoken: String, modifier: Modifier = Modifier) {
    val style = MaterialTheme.typography.headlineMedium.copy(
        fontFamily = OxeFonts.mono,
        fontSize = OxeType.textDisplay,
        fontWeight = FontWeight.SemiBold,
        fontFeatureSettings = "tnum",
    )
    val measure = rememberTextMeasurer()
    val groups = code.take(6).chunked(3)
    BoxWithConstraints(
        modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = spoken },
        contentAlignment = Alignment.Center,
    ) {
        val glyph = code.take(6).maxOfOrNull { measure.measure(it.toString(), style = style).size.width } ?: 0
        val minTile = with(LocalDensity.current) { glyph.toDp() + OxeSpace.space3 }
        val gap = OxeSpace.space1
        val between = OxeSpace.space4
        val split = maxWidth < minTile * 6 + gap * 4 + between
        val available = if (split) maxWidth else (maxWidth - between) / 2
        val tile = minOf(maxOf(44.dp, minTile), (available - gap * 2) / 3).coerceAtLeast(0.dp)
        @Composable
        fun Group(value: String) {
            Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                value.forEach { char ->
                    val shape = MobileLayout.group
                    Box(
                        Modifier.width(tile).heightIn(min = 60.dp)
                            .background(Oxe.colors.surfaceSunken, shape)
                            .border(1.dp, Oxe.colors.borderControl, shape)
                            .padding(vertical = OxeSpace.space2),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(char.toString(), style = style, color = Oxe.colors.textPrimary)
                    }
                }
            }
        }
        if (split) {
            Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                groups.forEach { Group(it) }
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(between)) {
                groups.forEach { Group(it) }
            }
        }
    }
}

/**
 * 1.5.2 A7 (OXE-381): how the camera slot tells its [Viewfinder] whether the camera is allowed; false hides the corner
 * guides and the scan line, so they don't cross the explanation shown before the camera is allowed.
 */
val LocalViewfinderGuides = staticCompositionLocalOf<(Boolean) -> Unit> { {} }

/** The camera in a dark square, with the corner guides and the scan line; [warning] when the last code was wrong. */
@Composable
fun Viewfinder(warning: Boolean, modifier: Modifier = Modifier, camera: @Composable (Modifier) -> Unit) {
    val activeScheme = Oxe.scheme
    val colors = Oxe.colors
    // Viewfinder always sits on a dark termBg surface: resolve guides & inner controls from the scheme's dark palette
    // so Xilogravura Light / Sergipe Light guides never drop below WCAG 3:1 contrast.
    val darkColors = remember(activeScheme) { oxeColorsFor(activeScheme, dark = true) }
    val guide = if (warning) darkColors.intentWarningSolid else darkColors.accent
    var guides by remember { mutableStateOf(true) }
    val setGuides = remember { { shown: Boolean -> guides = shown } }
    val frameShape = RoundedCornerShape(OxeRadius.group)
    Box(
        modifier
            .then(if (guides) Modifier.aspectRatio(1f) else Modifier)
            .clip(frameShape)
            .background(colors.termBg)
            .border(1.dp, colors.borderSubtle.copy(alpha = 0.42f), frameShape),
    ) {
        CompositionLocalProvider(LocalViewfinderGuides provides setGuides) {
            camera(if (guides) Modifier.fillMaxSize() else Modifier.fillMaxWidth())
        }
        if (guides) Canvas(Modifier.fillMaxSize().padding(20.dp).semantics { }) {
            val len = size.minDimension * 0.16f
            val w = 3.dp.toPx()
            val corners = listOf(
                Offset(0f, 0f) to Pair(Offset(len, 0f), Offset(0f, len)),
                Offset(size.width, 0f) to Pair(Offset(size.width - len, 0f), Offset(size.width, len)),
                Offset(0f, size.height) to Pair(Offset(len, size.height), Offset(0f, size.height - len)),
                Offset(size.width, size.height) to Pair(Offset(size.width - len, size.height), Offset(size.width, size.height - len)),
            )
            for ((corner, ends) in corners) {
                drawLine(guide, corner, ends.first, w, StrokeCap.Round)
                drawLine(guide, corner, ends.second, w, StrokeCap.Round)
            }
            // The scan line, steady across the middle with a soft ambient halo: shows where to hold the code.
            val lineStart = Offset(len * 0.45f, size.height / 2)
            val lineEnd = Offset(size.width - len * 0.45f, size.height / 2)
            drawLine(guide.copy(alpha = 0.16f), lineStart, lineEnd, 6.dp.toPx(), StrokeCap.Round)
            drawLine(guide.copy(alpha = 0.65f), lineStart, lineEnd, 1.75.dp.toPx(), StrokeCap.Round)
        }
        if (warning) {
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .padding(OxeSpace.space3)
                    .size(10.dp)
                    .background(darkColors.intentWarningSolid, CircleShape),
            )
        }
    }
}
