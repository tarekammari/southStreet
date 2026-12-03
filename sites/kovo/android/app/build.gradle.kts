import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Release signing: a PKCS12 key kept on the build server only (never in git).
val keyFile = System.getenv("KOVO_KEYSTORE")?.let { file(it) }

// Firebase (push: ringing and alerts while KOVO is closed). The values come from firebase.properties,
// which is not in git; without it the app works the same but cannot be woken up by the server.
val fb = Properties().apply {
    val f = rootProject.file("firebase.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun fbValue(k: String) = "\"" + (fb.getProperty(k) ?: "").replace("\"", "") + "\""

android {
    namespace = "tech.zayd1.kovo"
    compileSdk = 35

    defaultConfig {
        applicationId = "tech.zayd1.kovo"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("KOVO_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("KOVO_VERSION_NAME") ?: "1.0.0"
        buildConfigField("String", "SITE", "\"https://kovo.1zayd1.tech\"")
        buildConfigField("String", "FB_APP_ID", fbValue("appId"))
        buildConfigField("String", "FB_API_KEY", fbValue("apiKey"))
        buildConfigField("String", "FB_PROJECT_ID", fbValue("projectId"))
        buildConfigField("String", "FB_SENDER_ID", fbValue("senderId"))
    }

    signingConfigs {
        if (keyFile != null && keyFile.exists()) {
            create("release") {
                storeFile = keyFile
                storeType = "pkcs12"
                storePassword = System.getenv("KOVO_KEYSTORE_PASSWORD")
                keyAlias = "kovo"
                keyPassword = System.getenv("KOVO_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.browser:browser:1.8.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.firebase:firebase-messaging:24.1.0")
}
