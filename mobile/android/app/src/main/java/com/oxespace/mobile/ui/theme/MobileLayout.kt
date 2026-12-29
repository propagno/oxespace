package com.oxespace.mobile.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape

/** Geometry shared by the phone reader, action surfaces and navigation. */
internal object MobileLayout {
    val target = OxeSpace.space12
    val gutter = OxeSpace.space4
    val inset = OxeSpace.space2
    val block = OxeSpace.space5
    val prompt = RoundedCornerShape(block, block, OxeSpace.space1, block)
    val composer = RoundedCornerShape(OxeSpace.space6)
    val group = RoundedCornerShape(OxeRadius.xl)
}
