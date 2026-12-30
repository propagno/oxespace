package com.oxespace.mobile.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape

/** Geometry shared by the phone reader, action surfaces and navigation. */
internal object MobileLayout {
    val target = OxeSpace.space12
    val gutter = OxeSpace.space4
    val inset = OxeSpace.space2
    val block = OxeSpace.space5
    val prompt = RoundedCornerShape(OxeRadius.xl)
    val composer = RoundedCornerShape(OxeRadius.full)
    val expandedComposer = RoundedCornerShape(OxeRadius.xl)
    val group = RoundedCornerShape(OxeRadius.xl)
}
