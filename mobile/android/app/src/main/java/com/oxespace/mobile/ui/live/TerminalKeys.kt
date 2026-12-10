package com.oxespace.mobile.ui.live

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.showHidden
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeFonts
import com.oxespace.mobile.ui.theme.OxeRadius
import com.oxespace.mobile.ui.theme.OxeSpace

/*
 * M11: the keys a phone keyboard doesn't have, for a pane the desktop lets the phone type into. Each sends exactly the
 * bytes a terminal expects (xterm), through the same terminal.write and presence gate as a typed line.
 */

enum class TerminalKey(val label: String, val bytes: String) {
    ESC("Esc", "\u001b"),
    TAB("Tab", "\t"),
    BACK_TAB("⇧Tab", "\u001b[Z"),
    CTRL_C("Ctrl+C", "\u0003"),
    // T18-c: a bare Enter, to confirm a CLI menu choice or "press Enter".
    ENTER("Enter", "\r"),
    UP("↑", "\u001b[A"),
    DOWN("↓", "\u001b[B"),
    LEFT("←", "\u001b[D"),
    RIGHT("→", "\u001b[C"),
}

/**
 * OXE-384: common Ctrl chords offered when the sticky Ctrl key is latched, so heavy terminal users can send EOF,
 * redraw, reverse-search, suspend or interrupt with a single thumb tap without opening the soft keyboard.
 */
enum class CtrlChord(val label: String, val letter: Char, val bytes: String) {
    C("^C", 'C', "\u0003"),
    D("^D", 'D', "\u0004"),
    L("^L", 'L', "\u000c"),
    R("^R", 'R', "\u0012"),
    Z("^Z", 'Z', "\u001a"),
}

/**
 * Maps a single ASCII character to its xterm Ctrl chord byte (0x00..0x1F), or null when the character has no control
 * code. Covers A–Z / a–z (Ctrl+A = 0x01 … Ctrl+Z = 0x1A) and `@`, `[`, `\`, `]`, `^`, `_`.
 */
fun ctrlBytes(char: Char): String? = when (val upper = char.uppercaseChar()) {
    in 'A'..'Z' -> (upper.code - 64).toChar().toString()
    '@' -> "\u0000"
    '[' -> "\u001b"
    '\\' -> "\u001c"
    ']' -> "\u001d"
    '^' -> "\u001e"
    '_' -> "\u001f"
    else -> null
}

/**
 * When sticky Ctrl is latched and the person types one character at the end of the field, returns the control byte to
 * send immediately instead of inserting the character; null for deletions, pastes or non-control characters.
 */
fun stickyCtrlInput(previous: String, current: String): String? {
    if (current.length != previous.length + 1 || !current.startsWith(previous)) return null
    return ctrlBytes(current.last())
}

/** The terminal's text sizes (sp); the middle one is the desktop's terminal size on a phone. */
enum class TerminalTextSize(val sp: Int) { SMALL(11), MEDIUM(13), LARGE(16) }

/** A stored size name back to a size; anything unknown is the default. */
fun terminalTextSize(stored: String?): TerminalTextSize = TerminalTextSize.entries.firstOrNull { it.name == stored } ?: TerminalTextSize.MEDIUM

/** What a line needs before it goes to a terminal (SECURITY #386): nothing, a look at its hidden characters, or an OK for its lines. */
sealed interface LineCheck {
    data object Clear : LineCheck

    /** Control or format characters (ESC, bidi, zero-width…) that would act unseen: shown written out instead. */
    data class Hidden(val shown: String) : LineCheck

    /** Several lines: each would run as typed, so the person says so first. */
    data class Lines(val count: Int) : LineCheck
}

/** Pasted or typed text, as it would go: hidden characters first (they can hide lines too), then line breaks. */
fun lineCheck(text: String): LineCheck {
    val flat = text.replace("\r\n", "\n").replace('\r', '\n')
    val shown = showHidden(flat)
    if (shown != flat) return LineCheck.Hidden(shown)
    val lines = flat.trimEnd('\n').split('\n').size
    return if (lines > 1) LineCheck.Lines(lines) else LineCheck.Clear
}

/**
 * Esc, Tab, ⇧Tab, sticky Ctrl, Ctrl+C, the arrows and Paste: the keys a phone keyboard lacks (M11),
 * rendered as crisp low-border keycaps inside 48 dp touch targets, scrolling sideways with soft edge fades.
 */
@Composable
internal fun TerminalKeyRow(
    enabled: Boolean,
    ctrlActive: Boolean,
    onToggleCtrl: () -> Unit,
    onCtrlChord: (CtrlChord) -> Unit,
    onKey: (TerminalKey) -> Unit,
    onPaste: () -> Unit,
    fadeColor: Color = Oxe.colors.surfaceCanvas,
) {
    val scroll = rememberScrollState()
    val ctrlSpoken = stringResource(if (ctrlActive) R.string.terminal_key_ctrl_active else R.string.terminal_key_ctrl)
    Box(
        Modifier
            .fillMaxWidth()
            .drawWithContent {
                drawContent()
                val fade = 24.dp.toPx()
                val clear = fadeColor.copy(alpha = 0f)
                if (scroll.value > 0) {
                    drawRect(
                        Brush.horizontalGradient(listOf(fadeColor, clear), startX = 0f, endX = fade),
                        size = Size(fade, size.height),
                    )
                }
                if (scroll.value < scroll.maxValue) {
                    drawRect(
                        Brush.horizontalGradient(listOf(clear, fadeColor), startX = size.width - fade, endX = size.width),
                        topLeft = Offset(size.width - fade, 0f),
                        size = Size(fade, size.height),
                    )
                }
            },
    ) {
        Row(
            Modifier.fillMaxWidth().horizontalScroll(scroll),
            horizontalArrangement = Arrangement.spacedBy(OxeSpace.space1_5),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            for (key in TerminalKey.entries) {
                if (key == TerminalKey.CTRL_C) {
                    TerminalKeyCap(
                        label = "Ctrl",
                        onClick = onToggleCtrl,
                        enabled = enabled,
                        active = ctrlActive,
                        fontFamily = OxeFonts.mono,
                        modifier = Modifier.semantics {
                            contentDescription = ctrlSpoken
                            selected = ctrlActive
                        },
                    )
                    if (ctrlActive) {
                        for (chord in CtrlChord.entries) {
                            val chordSpoken = "Ctrl+${chord.letter}"
                            TerminalKeyCap(
                                label = chord.label,
                                onClick = { onCtrlChord(chord) },
                                enabled = enabled,
                                subtleAccent = true,
                                fontFamily = OxeFonts.mono,
                                modifier = Modifier.semantics { contentDescription = chordSpoken },
                            )
                        }
                    }
                }
                val spoken = terminalKeyName(key)?.let { stringResource(it) }
                TerminalKeyCap(
                    label = key.label,
                    onClick = { onKey(key) },
                    enabled = enabled,
                    fontFamily = OxeFonts.mono,
                    modifier = if (spoken != null) Modifier.semantics { contentDescription = spoken } else Modifier,
                )
            }
            TerminalKeyCap(
                label = stringResource(R.string.terminal_paste),
                onClick = onPaste,
                enabled = enabled,
                fontFamily = null,
            )
        }
    }
}

/** Tactile low-border keycap (`OxeRadius.md`) centered inside a 48 dp minimum touch target. */
@Composable
private fun TerminalKeyCap(
    label: String,
    onClick: () -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    active: Boolean = false,
    subtleAccent: Boolean = false,
    fontFamily: FontFamily? = OxeFonts.mono,
) {
    val haptic = LocalHapticFeedback.current
    val shape = RoundedCornerShape(OxeRadius.md)
    val bg = when {
        active -> Oxe.colors.accentSoft
        subtleAccent -> Oxe.colors.accentSoft.copy(alpha = 0.65f)
        else -> Oxe.colors.surfaceRaised
    }
    val stroke = when {
        active -> Oxe.colors.accent
        subtleAccent -> Oxe.colors.accentBorder.copy(alpha = 0.6f)
        else -> Oxe.colors.borderSubtle.copy(alpha = 0.45f)
    }
    val fg = when {
        active || subtleAccent -> Oxe.colors.textAccent
        else -> Oxe.colors.textPrimary
    }
    Box(
        modifier
            .widthIn(min = 48.dp)
            .heightIn(min = 48.dp)
            .semantics(mergeDescendants = true) {}
            .clickable(enabled = enabled, role = Role.Button, onClick = {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            })
            .alpha(if (enabled) 1f else 0.45f),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .widthIn(min = 40.dp)
                .heightIn(min = 34.dp)
                .clip(shape)
                .background(bg, shape)
                .border(1.dp, stroke, shape)
                .padding(horizontal = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge.copy(
                    fontFamily = fontFamily ?: MaterialTheme.typography.labelLarge.fontFamily,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                ),
                color = fg,
                maxLines = 1,
            )
        }
    }
}

private fun terminalKeyName(key: TerminalKey): Int? = when (key) {
    TerminalKey.UP -> R.string.terminal_key_up
    TerminalKey.DOWN -> R.string.terminal_key_down
    TerminalKey.LEFT -> R.string.terminal_key_left
    TerminalKey.RIGHT -> R.string.terminal_key_right
    else -> null
}
