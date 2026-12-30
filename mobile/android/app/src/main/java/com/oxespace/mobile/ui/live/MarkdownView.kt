package com.oxespace.mobile.ui.live

import android.content.ClipData
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.R
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeCodeStyle
import com.oxespace.mobile.ui.theme.OxeColors
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace
import com.oxespace.mobile.ui.theme.OxeType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/*
 * The agent's Markdown drawn on the phone (Markdown.kt parses it), at the level of OxeChat's .thread-markdown
 * (OXE-19 CA-1..4): headings in the interface family at weight 600 by BRD-07's roles (# titleMedium 16, ## 14, ### 13),
 * italics, http(s) links that Compose opens in the system browser (LocalUriHandler), borderless editorial tables that
 * scroll sideways, and sleek code cards with an integrated header bar and ghost copy action. Nothing under 11 sp;
 * radii only OxeRadius.
 */

@Composable
internal fun MarkdownText(text: String, truncated: Boolean) {
    val blocks = remember(text) { parseMarkdown(text) }
    Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space3)) {
        blocks.forEachIndexed { index, block ->
            when (block) {
                is MdBlock.Heading -> Column(
                    Modifier.padding(top = if (index > 0) OxeSpace.space1 else 0.dp),
                    verticalArrangement = Arrangement.spacedBy(OxeSpace.space1),
                ) {
                    Text(
                        markdownSpans(block.spans),
                        style = headingStyle(block.level),
                        modifier = Modifier.semantics { heading() },
                    )
                    if (block.level == 2) {
                        HorizontalDivider(
                            thickness = 1.dp,
                            color = Oxe.colors.borderSubtle.copy(alpha = 0.45f),
                        )
                    }
                }
                is MdBlock.Paragraph -> Text(markdownSpans(block.spans), style = MaterialTheme.typography.bodyLarge)
                is MdBlock.Bullet -> Row(horizontalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
                    Text(
                        block.marker,
                        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = OxeType.weightSemibold),
                        color = Oxe.colors.textSecondary,
                    )
                    Text(markdownSpans(block.spans), style = MaterialTheme.typography.bodyLarge)
                }
                is MdBlock.Code -> CodeBlock(block.text, language = block.language)
                is MdBlock.Table -> TableBlock(block)
            }
        }
        if (truncated) Text(stringResource(R.string.thread_truncated), style = MaterialTheme.typography.bodySmall, color = Oxe.colors.textMuted)
    }
}

/** BRD-07's heading roles: # is titleMedium (16), ## 14, ### and deeper 13, all in the interface family at 600. */
@Composable
private fun headingStyle(level: Int): TextStyle {
    val size = when (level) {
        1 -> OxeType.textLg
        2 -> OxeType.textMd
        else -> OxeType.textSm
    }
    return MaterialTheme.typography.titleMedium.copy(fontSize = size, lineHeight = size * OxeType.leadingSnug, fontWeight = OxeType.weightSemibold)
}

@Composable
private fun markdownSpans(spans: List<MdSpan>): AnnotatedString {
    val code = SpanStyle(
        fontFamily = OxeCodeStyle.fontFamily,
        fontSize = OxeCodeStyle.fontSize,
        color = Oxe.colors.textPrimary,
        background = Oxe.colors.textPrimary.copy(alpha = 0.10f),
    )
    val link = TextLinkStyles(style = SpanStyle(color = Oxe.colors.textAccent, textDecoration = TextDecoration.Underline))
    return buildAnnotatedString {
        for (span in spans) {
            when (span) {
                is MdSpan.Plain -> append(span.text)
                is MdSpan.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(span.text) }
                is MdSpan.Italic -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(span.text) }
                is MdSpan.Code -> withStyle(code) { append(span.text) }
                is MdSpan.Link -> withLink(LinkAnnotation.Url(span.url, link)) { append(span.text) }
            }
        }
    }
}

/**
 * A borderless editorial pipe table: one column per header cell so columns align, SemiBold header row,
 * whisper-quiet horizontal hairline dividers between rows, and horizontal scroll when wide.
 */
@Composable
private fun TableBlock(table: MdBlock.Table) {
    val body = MaterialTheme.typography.bodyMedium.copy(color = Oxe.colors.textPrimary)
    val head = body.copy(fontWeight = OxeType.weightSemibold)
    val headerDivider = Oxe.colors.borderSubtle.copy(alpha = 0.55f)
    val rowDivider = Oxe.colors.borderSubtle.copy(alpha = 0.40f)
    Box(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
    ) {
        Row {
            table.header.forEachIndexed { column, title ->
                Column(Modifier.width(IntrinsicSize.Max)) {
                    TableCell(title, head, dividerColor = headerDivider)
                    table.rows.forEachIndexed { rowIndex, row ->
                        TableCell(
                            row.getOrElse(column) { emptyList() },
                            body,
                            dividerColor = if (rowIndex < table.rows.lastIndex) rowDivider else null,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TableCell(cell: List<MdSpan>, style: TextStyle, dividerColor: Color?) {
    Text(
        markdownSpans(cell),
        style = style,
        maxLines = 1,
        softWrap = false,
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (dividerColor != null) {
                    Modifier.drawBehind {
                        val stroke = 1.dp.toPx()
                        drawLine(
                            color = dividerColor,
                            start = Offset(0f, size.height - stroke / 2f),
                            end = Offset(size.width, size.height - stroke / 2f),
                            strokeWidth = stroke,
                        )
                    }
                } else {
                    Modifier
                },
            )
            .padding(horizontal = 12.dp, vertical = 10.dp),
    )
}

/**
 * A sleek code card with an integrated top header (language label + ghost copy action) and a horizontally
 * scrollable Plex Mono body. `lineBackground` tints a line (a diff's added and removed lines, OXE-385);
 * Copy always copies the plain text.
 */
@Composable
fun CodeBlock(
    text: String,
    language: String? = null,
    lineBackground: ((String) -> Color?)? = null,
) {
    val clipboard = LocalClipboard.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val colors = Oxe.colors
    var copied by remember(text) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(COPIED_MS); copied = false } }
    val shape = MobileLayout.group
    val label = language?.trim()?.takeIf { it.isNotEmpty() }
    val actionColor = if (copied) colors.intentSuccessFg else colors.textSecondary
    val body = if (lineBackground != null) {
        tintedLines(text, lineBackground)
    } else {
        remember(text, colors) { highlightCode(text, colors) }
    }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.surfaceRaised, shape)
            .border(1.dp, colors.borderSubtle.copy(alpha = 0.45f), shape),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(colors.surfaceSunken)
                .padding(horizontal = 14.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
            ) {
                CodeGlyph(colors.textMuted)
                if (label != null) {
                    Text(
                        label,
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textSecondary,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
            Row(
                Modifier
                    .clip(RoundedCornerShape(OxeRadius.sm))
                    .clickable(role = Role.Button) {
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("code", text))) }
                        copied = true
                    }
                    .heightIn(min = 32.dp)
                    .padding(horizontal = OxeSpace.space1_5, vertical = OxeSpace.space1),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
            ) {
                CopyGlyph(copied = copied, tint = actionColor)
                Text(
                    stringResource(if (copied) R.string.thread_copied else R.string.thread_copy),
                    style = MaterialTheme.typography.labelMedium,
                    color = actionColor,
                )
            }
        }
        HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle.copy(alpha = 0.35f))
        Text(
            body,
            style = OxeCodeStyle.copy(color = colors.textPrimary),
            softWrap = false,
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(14.dp),
        )
    }
}

/** Crisp 14 dp `</>` code glyph for the code card header (decorative, no text semantics). */
@Composable
private fun CodeGlyph(tint: Color) {
    Canvas(Modifier.size(14.dp)) {
        val stroke = Stroke(width = 1.35.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val w = size.width
        val h = size.height
        val left = Path().apply {
            moveTo(w * 0.32f, h * 0.28f)
            lineTo(w * 0.12f, h * 0.50f)
            lineTo(w * 0.32f, h * 0.72f)
        }
        val right = Path().apply {
            moveTo(w * 0.68f, h * 0.28f)
            lineTo(w * 0.88f, h * 0.50f)
            lineTo(w * 0.68f, h * 0.72f)
        }
        drawPath(left, color = tint, style = stroke)
        drawPath(right, color = tint, style = stroke)
        drawLine(
            color = tint,
            start = Offset(w * 0.56f, h * 0.20f),
            end = Offset(w * 0.44f, h * 0.80f),
            strokeWidth = 1.35.dp.toPx(),
            cap = StrokeCap.Round,
        )
    }
}

/** Crisp 14 dp copy / check glyph for the ghost copy action (decorative, no text semantics). */
@Composable
private fun CopyGlyph(copied: Boolean, tint: Color) {
    Canvas(Modifier.size(14.dp)) {
        val stroke = Stroke(width = 1.35.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val w = size.width
        val h = size.height
        if (copied) {
            val check = Path().apply {
                moveTo(w * 0.18f, h * 0.54f)
                lineTo(w * 0.40f, h * 0.76f)
                lineTo(w * 0.84f, h * 0.26f)
            }
            drawPath(check, color = tint, style = stroke)
        } else {
            val r = CornerRadius(1.8.dp.toPx(), 1.8.dp.toPx())
            drawRoundRect(
                color = tint,
                topLeft = Offset(w * 0.34f, h * 0.34f),
                size = Size(w * 0.54f, h * 0.54f),
                cornerRadius = r,
                style = stroke,
            )
            val back = Path().apply {
                moveTo(w * 0.66f, h * 0.34f)
                lineTo(w * 0.66f, h * 0.20f)
                quadraticTo(w * 0.66f, h * 0.12f, w * 0.58f, h * 0.12f)
                lineTo(w * 0.20f, h * 0.12f)
                quadraticTo(w * 0.12f, h * 0.12f, w * 0.12f, h * 0.20f)
                lineTo(w * 0.12f, h * 0.58f)
                quadraticTo(w * 0.12f, h * 0.66f, w * 0.20f, h * 0.66f)
                lineTo(w * 0.34f, h * 0.66f)
            }
            drawPath(back, color = tint, style = stroke)
        }
    }
}

private const val COPIED_MS = 2_000L
private const val HIGHLIGHT_MAX_CHARS = 12_000

private val SYNTAX_KEYWORDS = setOf(
    "val", "var", "fun", "class", "interface", "object", "return", "if", "else", "when", "for", "while",
    "import", "export", "from", "const", "let", "function", "async", "await", "try", "catch", "throw",
    "new", "type", "def", "pass", "in", "not", "and", "or", "true", "false", "null", "None",
    "SELECT", "FROM", "WHERE", "JOIN", "INSERT", "UPDATE", "DELETE",
    "npm", "npx", "git", "cargo", "docker", "sudo", "cd", "rm",
)

private val SYNTAX_TOKEN_REGEX = Regex(
    """(/\*[\s\S]*?\*/|//[^\n]*|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b""",
)

/** Single-pass zero-dependency syntax highlighting using the Sergipe OKLCH syntax tokens from [OxeColors]. */
internal fun highlightCode(code: String, colors: OxeColors): AnnotatedString {
    if (code.isEmpty() || code.length > HIGHLIGHT_MAX_CHARS) return AnnotatedString(code)
    val commentStyle = SpanStyle(color = colors.synCm, fontStyle = FontStyle.Italic)
    val stringStyle = SpanStyle(color = colors.synStr)
    val keyStyle = SpanStyle(color = colors.synKey)
    val numberStyle = SpanStyle(color = colors.synNum)
    val keywordStyle = SpanStyle(color = colors.synKw)
    val typeStyle = SpanStyle(color = colors.synType)
    val fnStyle = SpanStyle(color = colors.synFn)
    return buildAnnotatedString {
        append(code)
        for (match in SYNTAX_TOKEN_REGEX.findAll(code)) {
            val start = match.range.first
            val end = match.range.last + 1
            val style = when {
                match.groups[1] != null -> commentStyle
                match.groups[2] != null -> if (isFollowedBy(code, end, ':')) keyStyle else stringStyle
                match.groups[3] != null -> numberStyle
                else -> {
                    val word = match.value
                    when {
                        word in SYNTAX_KEYWORDS -> keywordStyle
                        word[0].isUpperCase() -> typeStyle
                        isFollowedBy(code, end, '(') -> fnStyle
                        else -> null
                    }
                }
            }
            if (style != null) addStyle(style, start, end)
        }
    }
}

private fun isFollowedBy(code: String, index: Int, target: Char): Boolean {
    var i = index
    while (i < code.length && (code[i] == ' ' || code[i] == '\t')) i++
    return i < code.length && code[i] == target
}

/** `text` with each line given the background `lineBackground` picks for it, if any. */
internal fun tintedLines(text: String, lineBackground: (String) -> Color?): AnnotatedString = buildAnnotatedString {
    text.split('\n').forEachIndexed { index, line ->
        if (index > 0) append('\n')
        val background = lineBackground(line)
        if (background == null) append(line) else withStyle(SpanStyle(background = background)) { append(line) }
    }
}
