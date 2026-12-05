# SB OMS Android app

A Trusted Web Activity (TWA): a small APK that opens https://oms.saibalajidigitals.com full screen
in the phone's Chrome. It holds no app code of its own, so every website deploy reaches the app at
once. Nobody has to reinstall it.

- Package: `com.saibalajidigitals.oms`
- The site serves the built APK at `/app/sb-oms.apk` (`apps/web/public/app/`). The account menu's
  "Install app" links to it.
- The site proves it trusts the app with `apps/web/public/.well-known/assetlinks.json`. If that file
  is missing, or its fingerprint does not match the signing key, the app still works but Chrome
  shows its address bar at the top.

## The signing key (keep it safe)

The release key is **outside this repository**:
`C:\Users\ASUS\OneDrive\Desktop\SB-OMS-android-signing\` holds `sb-oms-release.jks` and
`keystore.properties` (its passwords). Keep a second copy somewhere safe. If the key is lost,
phones cannot update the installed app: everyone has to uninstall it and install a new one, and
`assetlinks.json` needs the new fingerprint.

SHA-256 fingerprint of the key:
`C8:E9:07:12:CC:B6:C4:00:87:DC:14:AF:C8:94:66:F3:F0:9B:33:92:0A:3B:F6:FA:E2:51:A6:F6:A1:F8:8E:8C`

## Build

Needs a JDK 17 to 23 and the Android SDK (platform 36). `local.properties` names the SDK folder.

```powershell
$env:JAVA_HOME = "C:\Program Files\Java\jdk-22"
cd android
.\gradlew.bat assembleRelease
Copy-Item app\build\outputs\apk\release\app-release.apk ..\apps\web\public\app\sb-oms.apk
```

The build reads the key from `../../../SB-OMS-android-signing/keystore.properties`, or from the file
named in the `SB_OMS_KEYSTORE_PROPS` environment variable.

A new APK is needed only when something in this folder changes (name, icon, address, colours).
Raise `versionCode` and `versionName` in `app/build.gradle` first, or phones refuse it as an update.

## Install on a phone

Download `/app/sb-oms.apk` on the phone, open it, and let the browser "install unknown apps" when
the phone asks. Chrome must be installed (it is on almost every Android phone). On a phone
without it, the app opens in another browser that supports custom tabs, with an address bar.

## iPhone

There is no APK for iPhone. In Safari: Share > Add to Home Screen. It opens full screen, like an
app. The account menu's "Install app" shows these steps on an iPhone.
