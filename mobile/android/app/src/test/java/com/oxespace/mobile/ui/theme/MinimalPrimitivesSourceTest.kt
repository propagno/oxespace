package com.oxespace.mobile.ui.theme

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Guardrails for the Android Obsidian Minimal Compose design system (OXE-373):
 * - No hardcoded hex `Color(0x...)` literals outside theme token files (`OxeTokens.kt` / `OxeTheme.kt` / `Theme.kt`).
 * - No hardcoded numeric `.sp` literals outside theme token files.
 * - No raw Material 3 `Button`, `OutlinedButton`, `TextButton`, or `IconButton` imports/usages outside
 *   `OxeButton.kt` and `OxeIconButton.kt`.
 */
class MinimalPrimitivesSourceTest {
    /** Gradle runs unit tests from the module directory (`mobile/android/app`). */
    private val mainSources = File("src/main/java/com/oxespace/mobile")

    private val themeTokenFiles = setOf("OxeTokens.kt", "OxeTheme.kt", "Theme.kt")
    private val buttonPrimitiveFiles = setOf("OxeButton.kt", "OxeIconButton.kt")

    private val rawButtonImport = Regex("""import\s+androidx\.compose\.material3\.(Button|OutlinedButton|TextButton|IconButton)\b""")
    private val rawButtonCall = Regex("""(?<![A-Za-z0-9_.])(Button|OutlinedButton|TextButton|IconButton)\(""")
    private val spLiteral = Regex("""(?<![\w.])\d+(?:\.\d+)?\.sp\b""")
    private val hexColorLiteral = Regex("""Color\s*\(\s*0[xX]""")

    private fun isThemeTokenFile(file: File): Boolean =
        file.parentFile == mainSources.resolve("ui/theme") && file.name in themeTokenFiles

    private fun sources(): List<File> =
        mainSources.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()

    private fun stripComments(file: File): String = file.readText()
        .replace(Regex("""/\*[\s\S]*?\*/"""), "")
        .lines()
        .joinToString("\n") { line -> line.replace(Regex("""(?<!:)//.*$"""), "") }

    @Test
    fun scanFindsAndroidKotlinSources() {
        assertTrue("expected Kotlin sources under ${mainSources.absolutePath}", sources().size > 10)
    }

    @Test
    fun noHardcodedHexColorsOutsideThemeTokens() {
        val offenders = sources().filterNot(::isThemeTokenFile).flatMap { file ->
            val source = stripComments(file)
            hexColorLiteral.findAll(source).map { match ->
                val line = source.take(match.range.first).count { it == '\n' } + 1
                "${file.relativeTo(mainSources).invariantSeparatorsPath}:$line"
            }.toList()
        }
        assertEquals("Use generated color tokens outside ui/theme", emptyList<String>(), offenders)
    }

    @Test
    fun hexColorGuardCoversWrappedCallsAndLookalikeFileNames() {
        assertTrue(hexColorLiteral.containsMatchIn("Color(0xFF123456)"))
        assertTrue(hexColorLiteral.containsMatchIn("Color (\n  0XFF123456)"))
        assertTrue(isThemeTokenFile(mainSources.resolve("ui/theme/OxeTokens.kt")))
        assertTrue(!isThemeTokenFile(mainSources.resolve("ui/live/Theme.kt")))
    }

    @Test
    fun noHardcodedSpLiteralsOutsideThemeTokens() {
        val offenders = sources()
            .filter { it.name !in themeTokenFiles }
            .flatMap { file ->
                stripComments(file).lines().mapIndexedNotNull { idx, line ->
                    if (spLiteral.containsMatchIn(line)) "${file.name}:${idx + 1}: ${line.trim()}" else null
                }
            }
        assertEquals("hardcoded .sp literals must live only in OxeTokens.kt / Theme.kt", emptyList<String>(), offenders)
    }

    @Test
    fun noRawMaterialButtonsOutsideMinimalPrimitives() {
        val offenders = sources()
            .filter { it.name !in buttonPrimitiveFiles }
            .flatMap { file ->
                stripComments(file).lines().mapIndexedNotNull { idx, line ->
                    if (rawButtonImport.containsMatchIn(line) || rawButtonCall.containsMatchIn(line)) {
                        "${file.name}:${idx + 1}: ${line.trim()}"
                    } else {
                        null
                    }
                }
            }
        assertEquals(
            "raw Material 3 Button/OutlinedButton/TextButton/IconButton must not be used outside OxeButton.kt and OxeIconButton.kt",
            emptyList<String>(),
            offenders,
        )
    }
}
