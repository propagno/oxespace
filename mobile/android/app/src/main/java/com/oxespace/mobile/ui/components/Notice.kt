package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType

/*
 * 1.5.0 F10 CR-A42. Test: ComponentsSnapshotTest.
 * Design: #627 playground/HANDOFF-MOBILE.md "Components": `Notice(intent, icon, title, text, actions)`, a 4 dp
 * left semantic accent bar on a soft tonal intent surface, a tonal icon badge, title, text, and actions stacked full
 * width. Every problem and explanation (MG5).
 * The colours are the intent roles only (MG4: AttnUsageTest checks this file never reads the needs-you tokens).
 */

/** The four Notice intents: the colours come from `intentInfo*`, `intentSuccess*`, `intentWarning*`, `intentDanger*`. */
enum class NoticeIntent { INFO, SUCCESS, WARNING, DANGER }

/** One full-width action under a Notice or an EmptyState. */
data class NoticeAction(val label: String, val onClick: () -> Unit)

private class NoticeColors(val background: Color, val solid: Color, val title: Color)

@Composable
private fun noticeColors(intent: NoticeIntent): NoticeColors {
    val c = Oxe.colors
    return when (intent) {
        NoticeIntent.INFO -> NoticeColors(c.intentInfoBg, c.intentInfoSolid, c.intentInfoFg)
        NoticeIntent.SUCCESS -> NoticeColors(c.intentSuccessBg, c.intentSuccessSolid, c.intentSuccessFg)
        NoticeIntent.WARNING -> NoticeColors(c.intentWarningBg, c.intentWarningSolid, c.intentWarningFg)
        NoticeIntent.DANGER -> NoticeColors(c.intentDangerBg, c.intentDangerSolid, c.intentDangerFg)
    }
}

/** The icon each intent shows by default (the ported #606 paths); also the warning icon of the "No undo." line. */
@Composable
fun noticeIcon(intent: NoticeIntent): ImageVector = when (intent) {
    NoticeIntent.INFO -> OxeIcons.Info
    NoticeIntent.SUCCESS -> OxeIcons.CheckCircle
    NoticeIntent.WARNING -> OxeIcons.Warning
    NoticeIntent.DANGER -> OxeIcons.Danger
}

@Composable
fun Notice(
    intent: NoticeIntent,
    title: String,
    modifier: Modifier = Modifier,
    text: String? = null,
    icon: ImageVector? = null,
    actions: List<NoticeAction> = emptyList(),
) {
    val colors = noticeColors(intent)
    val shape = MobileLayout.group
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.background, shape)
            .drawWithContent {
                drawContent()
                drawRect(
                    color = colors.title,
                    topLeft = Offset.Zero,
                    size = Size(4.dp.toPx(), size.height),
                )
            }
            .padding(start = OxeSpace.space4, end = OxeSpace.space4, top = OxeSpace.space3, bottom = OxeSpace.space3),
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(OxeSpace.space3), verticalAlignment = Alignment.Top) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .background(colors.solid.copy(alpha = 0.14f), RoundedCornerShape(OxeRadius.md)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon ?: noticeIcon(intent), contentDescription = null, tint = colors.title, modifier = Modifier.size(17.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OxeSpace.space1)) {
                Text(
                    text = title,
                    color = colors.title,
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = OxeType.weightSemibold),
                )
                if (text != null) {
                    Text(text = text, color = colors.title, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        actions.forEachIndexed { index, action ->
            OxeButton(
                text = action.label,
                onClick = action.onClick,
                modifier = Modifier.fillMaxWidth(),
                kind = if (index == 0) OxeButtonKind.SECONDARY else OxeButtonKind.GHOST,
            )
        }
    }
}
