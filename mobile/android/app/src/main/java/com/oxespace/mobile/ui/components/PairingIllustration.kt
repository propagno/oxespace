package com.oxespace.mobile.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.theme.Oxe

/** A desktop and a phone share the same horizon. Decorative, with no QR or live status. */
@Composable
fun PairingIllustration(modifier: Modifier = Modifier) {
    val c = Oxe.colors
    Box(modifier.fillMaxWidth().clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        Box(Modifier.widthIn(max = 350.dp).fillMaxWidth().aspectRatio(320f / 136f)) {
            Canvas(Modifier.fillMaxSize()) {
                val scale = size.width / 320f
                withTransform({ scale(scale, scale, pivot = Offset.Zero) }) {
                    drawCircle(c.brandSun, 22f, Offset(248f, 42f))
                    val coast = Path().apply {
                        moveTo(0f, 108f)
                        cubicTo(80f, 60f, 159f, 127f, 214f, 92f)
                        cubicTo(252f, 68f, 272f, 63f, 320f, 78f)
                        lineTo(320f, 136f)
                        lineTo(0f, 136f)
                        close()
                    }
                    drawPath(coast, c.accentSoft)
                    val ink = c.textPrimary
                    val accent = c.textAccent
                    val stroke = Stroke(width = 3.5f)
                    fun device(x: Float, y: Float, w: Float, h: Float) {
                        val origin = Offset(x, y)
                        val bounds = Size(w, h)
                        drawRoundRect(c.surfaceRaised, origin, bounds, CornerRadius(9f))
                        drawRoundRect(ink, origin, bounds, CornerRadius(9f), style = stroke)
                    }
                    fun line(x: Float, y: Float, endX: Float, endY: Float, highlighted: Boolean = false) {
                        drawLine(if (highlighted) accent else ink, Offset(x, y), Offset(endX, endY), 3.5f, StrokeCap.Round)
                    }
                    device(58f, 19f, 146f, 85f)
                    line(131f, 104f, 131f, 119f)
                    line(115f, 119f, 147f, 119f)
                    line(73f, 35f, 85f, 35f)
                    line(92f, 35f, 97f, 35f)
                    line(79f, 56f, 92f, 67f, true)
                    line(92f, 67f, 79f, 78f, true)
                    line(103f, 78f, 122f, 78f, true)
                    device(177f, 43f, 48f, 80f)
                    line(195f, 51f, 207f, 51f)
                    line(190f, 82f, 198f, 90f, true)
                    line(198f, 90f, 213f, 75f, true)
                    line(199f, 115f, 203f, 115f)
                }
            }
        }
    }
}
