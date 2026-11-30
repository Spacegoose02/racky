# Builds a signed Racky APK for Android.
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File app\scripts\android-release.ps1
# It asks for the keystore password and keeps it only in this PowerShell process.
param(
  [string]$Keystore = "$env:USERPROFILE\racky-release.jks",
  [string]$Alias = "racky"
)
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Keystore)) { throw "Keystore not found: $Keystore" }

# Point the build at the Android SDK and NDK already on this PC. Without these, the Tauri CLI
# tries to download and install a fresh SDK.
# (An SDK installed from inside a packaged app such as the Claude desktop app can land in that app's private
# AppData copy instead; C:\Android\Sdk avoids that. See docs/apps.md.)
$sdk = @($env:ANDROID_HOME, "C:\Android\Sdk", "$env:LOCALAPPDATA\Android\Sdk") |
  Where-Object { $_ -and (Test-Path "$_\platform-tools") -and (Test-Path "$_\ndk") } | Select-Object -First 1
if (-not $sdk) { throw "No Android SDK with platform-tools and ndk found (looked at ANDROID_HOME, C:\Android\Sdk, $env:LOCALAPPDATA\Android\Sdk). Set ANDROID_HOME." }
$env:ANDROID_HOME = $sdk
if (-not $env:NDK_HOME -or -not (Test-Path $env:NDK_HOME) -or -not $env:NDK_HOME.StartsWith($sdk)) {
  $ndk = Get-ChildItem "$env:ANDROID_HOME\ndk" -Directory -ErrorAction SilentlyContinue |
    Sort-Object { [version]($_.Name -replace '[^0-9.].*$', '') } -Descending | Select-Object -First 1
  if (-not $ndk) { throw "No NDK in $env:ANDROID_HOME\ndk (install one with the SDK manager)" }
  $env:NDK_HOME = $ndk.FullName
}
if (-not $env:JAVA_HOME) {
  $jdk = Get-ChildItem "$env:USERPROFILE\.jdks" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($jdk) { $env:JAVA_HOME = $jdk.FullName }
}
Write-Host "Android SDK: $env:ANDROID_HOME"
Write-Host "NDK:         $env:NDK_HOME"
Write-Host "Java:        $env:JAVA_HOME"

$secure = Read-Host "Password for $Keystore" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $env:RACKY_KEYSTORE = $Keystore
  $env:RACKY_KEY_ALIAS = $Alias
  $env:RACKY_KEYSTORE_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  Push-Location (Join-Path $PSScriptRoot "..")
  try {
    npm run android:build
    if ($LASTEXITCODE -ne 0) { throw "android build failed" }
  } finally { Pop-Location }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Item Env:RACKY_KEYSTORE_PASSWORD -ErrorAction SilentlyContinue
}

$apk = Get-ChildItem (Join-Path $PSScriptRoot "..\src-tauri\gen\android\app\build\outputs\apk") -Recurse -Filter *.apk |
  Where-Object { $_.Name -notmatch "unsigned" } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($apk) { Write-Host "`nSigned APK: $($apk.FullName)" } else { Write-Warning "No signed APK found; check the build output above." }
