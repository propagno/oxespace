package com.oxespace.mobile.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape

/** Geometry shared by the phone reader, action surfaces and navigation. */
internal object MobileLayout {
    val target = OxeSpace.space12
    val gutter = OxeSpace.space4
    val inset = OxeSpace.space2
    val block = OxeSpace.space5
    val control = RoundedCornerShape(OxeRadius.control)
    // A dense keyboard row keeps the straight sides of the key legends.
    val keyCap = RoundedCornerShape(OxeRadius.lg)
    val sheet = RoundedCornerShape(topStart = OxeRadius.sheet, topEnd = OxeRadius.sheet)
    val prompt = RoundedCornerShape(OxeRadius.prompt, OxeRadius.prompt, OxeRadius.sm, OxeRadius.prompt)
    val composer = RoundedCornerShape(OxeRadius.full)
    val expandedComposer = RoundedCornerShape(OxeRadius.composer)
    val group = RoundedCornerShape(OxeRadius.group)
    private val first = RoundedCornerShape(OxeRadius.group, OxeRadius.group, OxeRadius.sm, OxeRadius.sm)
    private val inner = RoundedCornerShape(OxeRadius.sm)
    private val last = RoundedCornerShape(OxeRadius.sm, OxeRadius.sm, OxeRadius.group, OxeRadius.group)

    /** Independent focus targets, visually connected within the same section. */
    fun sectionRow(index: Int, lastIndex: Int) = when {
        lastIndex == 0 -> group
        index == 0 -> first
        index == lastIndex -> last
        else -> inner
    }
}
