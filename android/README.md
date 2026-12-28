# SBD Android apps

| App | Package | Build output | Installs over |
|---|---|---|---|
| SBD One | `com.saibalajidigitals.recce` | `one/release/app-one-release.apk` | SBD Recce |
| SBD BMS | `com.saibalajidigitals.oms` | `bms/release/app-bms-release.apk` | SBD CRM |
| SBD Field Force | `com.saibalajidigitals.fieldforce` | `field/release/app-field-release.apk` | SBD FieldForce |

The three apps are the same but for the name (owner, 2026-12-28), so anyone can use any of them.
Each is a Trusted Web Activity (TWA): a small APK that opens https://bms.saibalajidigitals.com full
screen in the phone's Chrome. Apart from location on duty (below) they hold no app code of their
own, so every website deploy reaches them at once. Nobody has to reinstall them.

- The site serves the SBD BMS APK at `/app/sbd-bms.apk` (`apps/web/public/app/`). The account menu's
  "Install app" links to it. The other two are handed out by hand.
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
Copy-Item app\build\outputs\apk\bms\release\app-bms-release.apk ..\apps\web\public\app\sbd-bms.apk
```

The build reads the key from `../../../SB-OMS-android-signing/keystore.properties`, or from the file
named in the `SB_OMS_KEYSTORE_PROPS` environment variable.

A new APK is needed only when something in this folder changes (name, icon, address, colours).
Raise `versionName` and all three `versionCode`s in `app/build.gradle` first, or phones refuse it as an update.

## Notifications

From version 1.1.0 (versionCode 2) the app declares the TWA `DelegationService`, so the site's
push alerts show as the app's own notifications (app name, bell icon `res/drawable/ic_notification.xml`
in the status bar), and Android 13+ asks "Allow SBD BMS to send notifications?" when the person
taps "Turn on alerts" in the app. Phones on 1.0.0 still get alerts, shown as coming from Chrome;
installing 1.1.0 over it (same key, higher versionCode) keeps the person signed in.

Push alerts need the server's VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` in
`/etc/sbd/api.env`, see `deploy/oracle/api.env.example`). Without them the "Turn on alerts" button
stays hidden.

## Location on duty

All three apps (`app/src/main`, package `track`) send the location of pasters, helpers and drivers
from their attendance login to the logout. The office sees it under Live Map on the site. Office
staff have no attendance login, so nothing is ever sent for them.

- After the login the site asks the server for a one-time code and opens `sbdtrack://start?code=...`.
  The app swaps the code for its own token and starts a location service with a fixed notification.
- To save battery, GPS runs only while the person moves. After about four minutes in one place it
  goes off, and the phone's movement sensor wakes it. Points are uploaded in compressed batches.
- The timings are in `PHONE_SETTINGS` (`apps/api/src/services/tracking.ts`). Phones take over a change
  with their next upload, without a new APK.
- It stops at the logout, or at 10 PM. After a restart, or when the phone's battery saver closes the
  app, Android does not let it start again by itself: a notification asks the person to tap.
- Each app opens the site with `track=1&app=<one, bms or field>`. The site offers location only on
  phones that have opened an app, and hands it to that same app (`apps/web/src/lib/tracker.ts`).
- `gradlew testBmsReleaseUnitTest` tests when it rests and when it wakes.

## Versions

All three apps:

- 2.0.0 (SBD One 2, SBD BMS 9, SBD Field Force 3): the new names, https://bms.saibalajidigitals.com,
  and location on duty in every app. They install over SBD Recce, SBD CRM and SBD FieldForce.

SBD FieldForce, before it became SBD Field Force:

- 1.0.0 (1): first release, with the location on duty that was tried in SBD CRM 1.6.0.

SBD CRM, before it became SBD BMS:

- 1.0.0 (1): first release as "SB OMS".
- 1.1.0 (2): push alerts as the app's own notifications.
- 1.2.0 (3): renamed to "SBD OMS". Installing it over an older copy updates the home-screen name.
- 1.3.0 (4): location for the recce form. Since 1.1.0 the app's delegation service made Chrome ask
  the app about location, and the app always said no ("Location is blocked"). Now
  `app/src/main/java/.../DelegationService.java` adds the location handler, and Android asks
  "Allow SBD CRM to access this device's location?" the first time.
- 1.4.0 (5): opens https://crm.saibalajidigitals.com (the site moved from oms. on 2026-12-15).
- 1.5.0 (6): renamed to "SBD CRM". Installing it over an older copy updates the home-screen name.
- 1.6.0 (7): location on duty. A pilot build only, never on the site.
- 1.7.0 (8): location on duty moved to SBD FieldForce. Otherwise the same as 1.5.0.

## Install on a phone

Download `/app/sbd-bms.apk` on the phone, open it, and let the browser "install unknown apps" when
the phone asks. Chrome must be installed (it is on almost every Android phone). On a phone
without it, the app opens in another browser that supports custom tabs, with an address bar.

## iPhone

There is no APK for iPhone. In Safari: Share > Add to Home Screen. It opens full screen, like an
app. The account menu's "Install app" shows these steps on an iPhone.
