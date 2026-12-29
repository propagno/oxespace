package com.oxespace.mobile.ui.live

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeSpace
import kotlin.math.PI
import kotlin.math.cos

/** A local echo lives only until the desktop supplies its own timeline. */
internal data class Delivery(
    val text: String,
    val after: Long?,
    val confirmed: Boolean = false,
    val delayed: Boolean = false,
)

@Composable
internal fun DeliveryLine(label: String, receipt: Boolean = false) {
    val pulse = Oxe.motion.durationPulse
    val accent = Oxe.colors.accent
    val phase = if (!receipt && pulse > 0) {
        rememberInfiniteTransition(label = "activity").animateFloat(
            0f, 1f, infiniteRepeatable(tween(pulse, easing = LinearEasing)), label = "phase",
        )
    } else null
    Row(
        Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Read animation state only in draw. Reduced motion keeps three still dots.
        if (receipt) {
            Icon(OxeIcons.Check, contentDescription = null, tint = accent, modifier = Modifier.size(OxeSpace.space5))
        } else Canvas(Modifier.size(OxeSpace.space5, OxeSpace.space3)) {
            repeat(3) { index ->
                val wave = phase?.let { cos(2.0 * PI * (it.value - index / 3.0)).toFloat() } ?: 1f
                val lift = if (phase == null) 0f else wave * size.height / 5f
                drawCircle(
                    color = accent,
                    radius = size.width / 8,
                    center = Offset(size.width * (index + 0.5f) / 3, center.y - lift),
                    alpha = 0.7f + 0.3f * wave,
                )
            }
        }
        Text(
            label,
            style = MaterialTheme.typography.bodyMedium,
            color = Oxe.colors.textSecondary,
            maxLines = if (receipt) Int.MAX_VALUE else 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
