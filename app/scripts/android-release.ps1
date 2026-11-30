# Builds a signed Racky APK for Android.
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File app\scripts\android-release.ps1
# It asks for the keystore password and keeps it only in this PowerShell process.
param(
  [string]$Keystore = "$env:USERPROFILE\racky-release.jks",
  [string]$Alias = "racky"
)
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Keystore)) { throw "Keystore not found: $Keystore" }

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
