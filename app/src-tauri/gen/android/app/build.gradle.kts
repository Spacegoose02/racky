import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

// Release signing. The keystore and its passwords stay on the build machine, never in git:
//   RACKY_KEYSTORE            path to the .jks (default: racky-release.jks in your home folder)
//   RACKY_KEYSTORE_PASSWORD   its password (app/scripts/android-release.ps1 asks for it)
//   RACKY_KEY_ALIAS           key alias (default: racky)
//   RACKY_KEY_PASSWORD        key password (default: same as the keystore's)
// Without RACKY_KEYSTORE_PASSWORD the release APK is built unsigned, as before.
val releaseKeystore = file(System.getenv("RACKY_KEYSTORE") ?: "${System.getProperty("user.home")}/racky-release.jks")
val releaseStorePassword: String? = System.getenv("RACKY_KEYSTORE_PASSWORD")?.takeIf { it.isNotEmpty() }

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "net.sgiu.racky"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "net.sgiu.racky"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        if (releaseStorePassword != null) {
            create("release") {
                if (!releaseKeystore.exists()) throw GradleException("Keystore not found: $releaseKeystore (set RACKY_KEYSTORE)")
                storeFile = releaseKeystore
                storePassword = releaseStorePassword
                keyAlias = System.getenv("RACKY_KEY_ALIAS") ?: "racky"
                keyPassword = System.getenv("RACKY_KEY_PASSWORD")?.takeIf { it.isNotEmpty() } ?: releaseStorePassword
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (releaseStorePassword != null) signingConfig = signingConfigs.getByName("release")
            else logger.warn("RACKY_KEYSTORE_PASSWORD is not set: the release APK will be unsigned (app/scripts/android-release.ps1 signs it)")
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
