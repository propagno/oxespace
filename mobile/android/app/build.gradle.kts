plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    // Screenshots of every screen in every state, light and dark, en and pt-BR (src/test/snapshots).
    alias(libs.plugins.paparazzi)
}

android {
    namespace = "com.oxespace.mobile"
    sourceSets.getByName("androidTest").kotlin.srcDir("../test-support/kotlin")
    compileSdk = 37

    defaultConfig {
        applicationId = "com.oxespace.mobile"
        minSdk = 28
        targetSdk = 37
        val manifest = rootProject.layout.projectDirectory.file("../../package.json")
        val desktop = groovy.json.JsonSlurper().parseText(providers.fileContents(manifest).asText.get()) as Map<*, *>
        versionName = providers.environmentVariable("ANDROID_VERSION_NAME").getOrElse(desktop["version"] as String)
        versionCode = versionCodeOf(versionName!!)
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    // Instrumented tests run on debug; the release workflow passes -Poxespace.testBuildType=minified to run the
    // release smoke test against the build R8 shrank.
    testBuildType = providers.gradleProperty("oxespace.testBuildType").getOrElse("debug")
    // CR-F10-9: a test marked @ReleaseOnly checks the shipped build only; the debug connected run leaves it out, since
    // AGP reports its skipped assumption as a failure there.
    if (testBuildType == "debug") defaultConfig.testInstrumentationRunnerArguments["notAnnotation"] = "com.oxespace.mobile.ReleaseOnly"

    // The release workflow builds unsigned and signs with apksigner in its own job (RELEASING.md). A local signed build
    // is possible with all four variables set; with any of them missing the release APK is simply unsigned.
    val keystore = providers.environmentVariable("ANDROID_KEYSTORE_PATH").orNull
    val storePass = providers.environmentVariable("ANDROID_KEYSTORE_PASSWORD").orNull
    val alias = providers.environmentVariable("ANDROID_KEY_ALIAS").orNull
    val keyPass = providers.environmentVariable("ANDROID_KEY_PASSWORD").orNull
    if (keystore != null && storePass != null && alias != null && keyPass != null) {
        signingConfigs.create("release") {
            storeFile = file(keystore)
            storePassword = storePass
            keyAlias = alias
            keyPassword = keyPass
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    // Only the explicitly requested QA debug build gets its own data, keys and launcher name.
    // Neither the ordinary debug package used by CI nor the signed package changes identity.
    if (providers.gradleProperty("oxespaceCaptureQa").orNull == "true") {
        buildTypes.getByName("debug").applicationIdSuffix = ".qa"
        sourceSets.getByName("debug").res.srcDir("src/captureQa/res")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
        // The release build exactly as R8 shrinks it, signed with the debug key so the smoke test can be installed
        // beside it. Never published: the release workflow checks it before attaching the real APK.
        create("minified") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
            proguardFile("minified-rules.pro")
            testProguardFiles("test-proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        // BuildConfig.DEBUG gates the homologation-only screen capture (SecureScreen).
        buildConfig = true
    }

    lint {
        warningsAsErrors = true
        abortOnError = true
        checkDependencies = true
        // New library releases are taken on purpose, in their own PR, not because lint saw them.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion")
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    implementation(project(":protocol"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.zxing.core)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)

    // API 37 removed the InputManager singleton used by the older transitive Espresso.
    androidTestImplementation(libs.androidx.test.espresso)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.okhttp.mockwebserver)
    androidTestImplementation(libs.okhttp.tls)
}

/** 1.4.0 → 10400, 1.12.3 → 11203: always grows with the version, as Android requires for updates. */
fun versionCodeOf(name: String): Int {
    val (major, minor, patch) = name.substringBefore('-').split('.').map { it.toInt() } + listOf(0, 0)
    require(major in 0..209999 && minor in 0..99 && patch in 0..99) { "Unsafe Android version code: $name" }
    return major * 10_000 + minor * 100 + patch
}
