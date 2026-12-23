package com.oxespace.mobile.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.R
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.OxeMotion
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType

/**
 * Whisper-quiet native Compose Sergipe Horizon silhouette (Wave 3 parity with desktop SergipeHorizonBackdrop).
 * Uses density-independent dp.toPx() geometry and height-proportional aspect ratios so silhouettes render
 * crisply across xhdpi, xxhdpi, xxxhdpi phones and wide tablets without distortion.
 */
@Composable
fun SergipeHorizonBackdrop(
    scheme: OxeColorSchemeId,
    modifier: Modifier = Modifier,
) {
    if (scheme == OxeColorSchemeId.DEFAULT) return
    val accent = Oxe.colors.accent
    val sun = Oxe.colors.brandSun
    val strokeColor = accent.copy(alpha = 0.24f)
    val fillColor = accent.copy(alpha = 0.09f)
    val warmColor = sun.copy(alpha = 0.18f)

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(56.dp)
            .clearAndSetSemantics {},
    ) {
        val w = size.width
        val h = size.height
        val baseY = h * 0.88f
        val strokeThin = 1.25.dp.toPx()
        val strokeMed = 1.8.dp.toPx()
        val strokeBold = 2.6.dp.toPx()

        when (scheme) {
            OxeColorSchemeId.ATALAIA -> {
                // Farol de Santa Luzia + 4 double-ribbed Arcos da Orla (height-proportional so tablets never stretch).
                val lighthouseX = w * 0.14f
                drawLine(strokeColor, Offset(lighthouseX, baseY), Offset(lighthouseX, h * 0.24f), strokeWidth = strokeBold, cap = StrokeCap.Round)
                drawCircle(warmColor, radius = 3.5.dp.toPx(), center = Offset(lighthouseX, h * 0.20f))
                val archWidth = (h * 0.62f).coerceAtMost(w * 0.13f)
                val archGap = archWidth * 0.22f
                val totalArchesW = archWidth * 4f + archGap * 3f
                val archStart = (w - totalArchesW) * 0.56f
                for (i in 0 until 4) {
                    val left = archStart + i * (archWidth + archGap)
                    drawArc(
                        color = strokeColor,
                        startAngle = 180f,
                        sweepAngle = 180f,
                        useCenter = false,
                        topLeft = Offset(left, h * 0.24f),
                        size = Size(archWidth, h * 1.20f),
                        style = Stroke(width = strokeMed, cap = StrokeCap.Round),
                    )
                }
                val waveAmp = 3.dp.toPx()
                val wave = Path().apply {
                    moveTo(0f, baseY)
                    quadraticTo(w * 0.25f, baseY - waveAmp, w * 0.5f, baseY)
                    quadraticTo(w * 0.75f, baseY + waveAmp, w, baseY)
                }
                drawPath(wave, color = strokeColor, style = Stroke(width = strokeThin))
            }

            OxeColorSchemeId.XINGO -> {
                // Gruta do Talhado canyon cliffs + gliding canoe on the Velho Chico.
                val canyon = Path().apply {
                    moveTo(0f, h)
                    lineTo(0f, h * 0.34f)
                    lineTo(w * 0.22f, h * 0.28f)
                    lineTo(w * 0.36f, h * 0.58f)
                    lineTo(w * 0.62f, h * 0.58f)
                    lineTo(w * 0.76f, h * 0.24f)
                    lineTo(w, h * 0.30f)
                    lineTo(w, h)
                    close()
                }
                drawPath(canyon, color = fillColor)
                drawLine(strokeColor, Offset(w * 0.16f, baseY), Offset(w * 0.84f, baseY), strokeWidth = strokeThin)
                val canoeHalfW = 14.dp.toPx()
                val canoeH = 4.5.dp.toPx()
                val canoe = Path().apply {
                    moveTo(w * 0.50f - canoeHalfW, baseY - 1.5.dp.toPx())
                    quadraticTo(w * 0.50f, baseY - canoeH - 1.5.dp.toPx(), w * 0.50f + canoeHalfW, baseY - 1.5.dp.toPx())
                    close()
                }
                drawPath(canoe, color = warmColor)
            }

            OxeColorSchemeId.TERRACOTA -> {
                // Rolling sertão hills + Carrapicho moringa pottery silhouette in dp units.
                val hills = Path().apply {
                    moveTo(0f, h)
                    quadraticTo(w * 0.28f, h * 0.42f, w * 0.56f, h * 0.74f)
                    quadraticTo(w * 0.82f, h * 0.48f, w, h * 0.70f)
                    lineTo(w, h)
                    close()
                }
                drawPath(hills, color = fillColor)
                val potX = w * 0.78f
                val potR = 6.5.dp.toPx()
                drawCircle(warmColor, radius = potR, center = Offset(potX, baseY - potR))
                drawLine(
                    strokeColor,
                    Offset(potX, baseY - potR * 1.9f),
                    Offset(potX, baseY - potR * 2.7f),
                    strokeWidth = strokeBold,
                    cap = StrokeCap.Round,
                )
            }

            OxeColorSchemeId.MANDACARU -> {
                // Botanical mandacaru cactus (dp-scaled arms) + Barco de Fogo night arc.
                val cactusX = w * 0.82f
                val armOffset = 7.dp.toPx()
                drawLine(strokeColor, Offset(cactusX, baseY), Offset(cactusX, h * 0.24f), strokeWidth = 3.dp.toPx(), cap = StrokeCap.Round)
                drawLine(strokeColor, Offset(cactusX, h * 0.58f), Offset(cactusX - armOffset, h * 0.58f), strokeWidth = strokeMed, cap = StrokeCap.Round)
                drawLine(strokeColor, Offset(cactusX - armOffset, h * 0.58f), Offset(cactusX - armOffset, h * 0.38f), strokeWidth = strokeMed, cap = StrokeCap.Round)
                drawLine(strokeColor, Offset(cactusX, h * 0.48f), Offset(cactusX + armOffset, h * 0.48f), strokeWidth = strokeMed, cap = StrokeCap.Round)
                drawLine(strokeColor, Offset(cactusX + armOffset, h * 0.48f), Offset(cactusX + armOffset, h * 0.30f), strokeWidth = strokeMed, cap = StrokeCap.Round)
                drawCircle(warmColor, radius = 2.6.dp.toPx(), center = Offset(cactusX, h * 0.19f))
                val arcW = (h * 2.8f).coerceAtMost(w * 0.58f)
                drawArc(
                    color = warmColor,
                    startAngle = 200f,
                    sweepAngle = 140f,
                    useCenter = false,
                    topLeft = Offset(w * 0.10f, h * 0.18f),
                    size = Size(arcW, h * 1.05f),
                    style = Stroke(width = strokeThin),
                )
            }

            OxeColorSchemeId.XILOGRAVURA -> {
                // Varal de Cordel with 3 woodcut folhetos anchored mathematically onto the quadratic Bezier wire.
                val x0 = w * 0.08f
                val y0 = h * 0.26f
                val cx = w * 0.50f
                val cy = h * 0.48f
                val x2 = w * 0.92f
                val y2 = h * 0.24f
                val linePath = Path().apply {
                    moveTo(x0, y0)
                    quadraticTo(cx, cy, x2, y2)
                }
                drawPath(linePath, color = strokeColor, style = Stroke(width = strokeThin))
                val sheetW = 12.dp.toPx()
                val sheetH = 15.dp.toPx()
                for (t in listOf(0.24f, 0.50f, 0.76f)) {
                    val inv = 1f - t
                    val fx = inv * inv * x0 + 2f * inv * t * cx + t * t * x2
                    val fy = inv * inv * y0 + 2f * inv * t * cy + t * t * y2
                    drawRect(
                        color = fillColor,
                        topLeft = Offset(fx - sheetW / 2f, fy),
                        size = Size(sheetW, sheetH),
                    )
                    drawRect(
                        color = strokeColor,
                        topLeft = Offset(fx - sheetW / 2f, fy),
                        size = Size(sheetW, sheetH),
                        style = Stroke(width = strokeThin),
                    )
                }
                drawLine(strokeColor, Offset(0f, baseY), Offset(w, baseY), strokeWidth = strokeThin)
            }

            OxeColorSchemeId.DEFAULT -> Unit
        }
    }
}

private data class SergipeMeta(
    val coords: String,
    val versesPt: List<String>,
    val versesEn: List<String>,
)

private fun sergipeMetaFor(scheme: OxeColorSchemeId): SergipeMeta = when (scheme) {
    OxeColorSchemeId.MANDACARU -> SergipeMeta(
        coords = "10°12'S 37°25'W · Sertão Sergipano",
        versesPt = listOf(
            "Quando o mandacaru fulora na seca, é sinal de chuva boa no sertão.",
            "No céu de Estância, o Barco de Fogo risca a noite de São João.",
            "Verde da caatinga que resiste firme — foco calmo no escuro.",
        ),
        versesEn = listOf(
            "When the mandacaru blooms in dry season, good rain is coming to the sertão.",
            "Over Estância, the Barco de Fogo sparks across the São João night.",
            "Caatinga green that stands firm — calm focus in the dark.",
        ),
    )
    OxeColorSchemeId.XINGO -> SergipeMeta(
        coords = "09°37'S 37°47'W · Cânion de Xingó",
        versesPt = listOf(
            "Entre paredões de arenito na Gruta do Talhado, o Velho Chico desliza calmo.",
            "A carranca na proa abre caminho nas águas verdes de Canindé.",
            "Profundidade de cânion e correnteza limpa em cada linha de código.",
        ),
        versesEn = listOf(
            "Between sandstone walls at Gruta do Talhado, the Velho Chico glides calm.",
            "The prow carranca clears the way across Canindé's emerald waters.",
            "Canyon depth and clean current through every line of code.",
        ),
    )
    OxeColorSchemeId.TERRACOTA -> SergipeMeta(
        coords = "10°17'S 36°36'W · Santana do São Francisco",
        versesPt = listOf(
            "Do barro queimado de Carrapicho nascem moringas que guardam água fresca.",
            "Artesanato de torno, paciência e fogo lento às margens do rio.",
            "Calor de cerâmica e cobre do sertão para longas jornadas de código.",
        ),
        versesEn = listOf(
            "From Carrapicho fired clay come moringas that keep water cool.",
            "Wheel-thrown craft, patience, and slow kiln fire along the river.",
            "Warmth of fired clay and sertão copper for long coding sessions.",
        ),
    )
    OxeColorSchemeId.ATALAIA -> SergipeMeta(
        coords = "10°59'S 37°03'W · Orla de Atalaia",
        versesPt = listOf(
            "Sob os quatro Arcos da Orla, a brisa de Aracaju encontra o Farol de Santa Luzia.",
            "Na Passarela do Caranguejo, o ritmo da costa vira conversa boa.",
            "Areia clara de dia, mar profundo à noite — leitura sem cansaço.",
        ),
        versesEn = listOf(
            "Beneath the four Arcos da Orla, Aracaju's breeze meets Santa Luzia lighthouse.",
            "Along Passarela do Caranguejo, coastal rhythm turns into good craft.",
            "Warm sand by day, deep sea by night — effortless reading.",
        ),
    )
    OxeColorSchemeId.XILOGRAVURA -> SergipeMeta(
        coords = "10°54'S 37°04'W · Cordel & Xilogravura",
        versesPt = listOf(
            "Talho firme na umburana, tinta preta e papel osso pendurado no varal.",
            "Cada verso de cordel cabe no bolso e atravessa gerações.",
            "Contraste absoluto de matriz gravada à mão, sem ruído de cor.",
        ),
        versesEn = listOf(
            "Crisp carve in umburana wood, deep ink, and bone paper on the cordel line.",
            "Every cordel verse fits in a pocket and travels across generations.",
            "Pure hand-carved print contrast with zero color noise.",
        ),
    )
    OxeColorSchemeId.DEFAULT -> SergipeMeta(
        coords = "10°56'S 37°04'W · Aracaju, Sergipe",
        versesPt = listOf(
            "Do menor estado do Brasil para o seu terminal, com rigor de atelier.",
            "Local-first, rápido no teclado e feito com orgulho em Sergipe.",
        ),
        versesEn = listOf(
            "From Brazil's smallest state to your terminal, crafted with atelier rigor.",
            "Local-first, fast on the keyboard, and proudly crafted in Sergipe.",
        ),
    )
}

/**
 * Interactive Sergipe Colophon & Easter Egg inside the Sergipe Palette Studio (Wave 3).
 * Tapping cycles authentic Sergipe verses with a transient tap pulse that always returns to 1f
 * (and skips animation under reduced motion). Wraps cleanly at 2.0x system font scale.
 */
@Composable
fun SergipeColophonCard(
    scheme: OxeColorSchemeId,
    modifier: Modifier = Modifier,
) {
    val colors = Oxe.colors
    val motion = Oxe.motion
    val haptic = LocalHapticFeedback.current
    val isPt = LocalConfiguration.current.locales[0]?.language?.lowercase()?.startsWith("pt") == true
    val meta = sergipeMetaFor(scheme)
    val verses = if (isPt) meta.versesPt else meta.versesEn
    var verseIndex by rememberSaveable(scheme) { mutableIntStateOf(0) }
    val pulse = remember { Animatable(1f) }
    LaunchedEffect(verseIndex) {
        if (verseIndex == 0 || motion.durationFast == 0) {
            pulse.snapTo(1f)
            return@LaunchedEffect
        }
        pulse.animateTo(0.985f, tween(durationMillis = motion.durationFast / 2, easing = OxeMotion.easeOut))
        pulse.animateTo(1f, tween(durationMillis = motion.durationFast, easing = OxeMotion.easeOut))
    }
    val shape = RoundedCornerShape(OxeRadius.lg)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = OxeSpace.space3, vertical = OxeSpace.space2)
            .graphicsLayer {
                scaleX = pulse.value
                scaleY = pulse.value
            }
            .clip(shape)
            .background(colors.surfaceSunken, shape)
            .border(1.dp, colors.borderSubtle, shape)
            .clickable(role = Role.Button) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                verseIndex = (verseIndex + 1) % verses.size
            },
    ) {
        SergipeHorizonBackdrop(
            scheme = scheme,
            modifier = Modifier.align(Alignment.BottomCenter),
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(OxeSpace.space3),
            verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.settings_about_colophon_origin),
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = OxeType.weightSemibold),
                    color = colors.textAccent,
                )
            }
            Text(
                text = meta.coords,
                style = MaterialTheme.typography.labelSmall,
                color = colors.textMuted,
            )
            Text(
                text = verses[verseIndex % verses.size],
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textPrimary,
            )
            Text(
                text = stringResource(R.string.settings_about_colophon_tap),
                style = MaterialTheme.typography.labelSmall,
                color = colors.textMuted,
            )
        }
    }
}
