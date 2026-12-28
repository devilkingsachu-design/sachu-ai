# Preserve WebView JavaScript bridge annotations and methods during R8/ProGuard shrinking
-keepattributes JavascriptInterface
-keepattributes *Annotation*

-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

-keep class com.sachu.assistant.AndroidBridge { *; }
