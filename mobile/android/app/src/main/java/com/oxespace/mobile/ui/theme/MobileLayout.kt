package com.oxespace.mobile.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape

/** Geometry shared by the phone reader, action surfaces and navigation. */
internal object MobileLayout {
    val target = OxeSpace.space12
    val gutter = OxeSpace.space4
    val inset = OxeSpace.space2
    val block = OxeSpace.space5
    val control = RoundedCornerShape(OxeRadius.lg)
    val sheet = RoundedCornerShape(topStart = OxeRadius.xl, topEnd = OxeRadius.xl)
    val prompt = RoundedCornerShape(OxeRadius.xl, OxeRadius.xl, OxeRadius.sm, OxeRadius.xl)
    val composer = RoundedCornerShape(OxeRadius.full)
    val expandedComposer = RoundedCornerShape(OxeRadius.xl)
    val group = RoundedCornerShape(OxeRadius.xl)
    private val first = RoundedCornerShape(OxeRadius.xl, OxeRadius.xl, OxeRadius.sm, OxeRadius.sm)
    private val inner = RoundedCornerShape(OxeRadius.sm)
    private val last = RoundedCornerShape(OxeRadius.sm, OxeRadius.sm, OxeRadius.xl, OxeRadius.xl)

    /** Independent focus targets, visually connected within the same section. */
    fun sectionRow(index: Int, lastIndex: Int) = when {
        lastIndex == 0 -> group
        index == 0 -> first
        index == lastIndex -> last
        else -> inner
    }
}
