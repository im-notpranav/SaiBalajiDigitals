package com.saibalajidigitals.oms.track;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.saibalajidigitals.oms.R;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * The small window between the website and the tracker. The site opens sbdtrack://start?code=…;
 * this explains, asks Android's permissions, swaps the code for a token, starts the tracker and
 * goes away. After the first day it only flashes past.
 *
 * Any web page could open this link, so a link alone never starts tracking for a new name: the
 * person sees whose duty it is and agrees. A "sync" link only makes the tracker ask the server.
 */
public class TrackActivity extends Activity {
    static final String CONTINUE = "com.saibalajidigitals.oms.track.CONTINUE";
    private static final int ASK = 1;

    private String code;
    /** Opened from "Location stopped": the shift is already paired. */
    private boolean again;
    /** The person was sent to a settings page; go on when they come back. */
    private boolean waiting;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setFinishOnTouchOutside(false);
        open(getIntent());
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        open(i);
    }

    private void open(Intent i) {
        Uri u = i.getData();
        again = CONTINUE.equals(i.getAction());
        code = u == null || !u.isHierarchical() ? null : u.getQueryParameter("code");
        if (u != null && "sync".equals(u.getHost())) {
            if (TrackService.running != null) startService(new Intent(this, TrackService.class));
            finish();
        } else if (again ? !Store.get(this).onDuty() : code == null) {
            finish();
        } else if (Store.get(this).agreedFor() == null) {
            explain();
        } else {
            permissions();
        }
    }

    private void explain() {
        show("Location on duty",
                getString(R.string.app_name) + " sends your location to the office from your attendance login until you log out, even when the screen is off or the app is closed.\n\n"
                        + "• It is used for attendance, routes and planning work.\n"
                        + "• It stops when you log out, and at night if you forget.\n"
                        + "• The office can see it for 90 days.\n"
                        + "• GPS rests while you stand still, to save battery.",
                "I agree", this::permissions, "Not now", this::finish);
    }

    private void permissions() {
        if (TrackService.allowed(this) || Build.VERSION.SDK_INT < 23) {
            locationSwitch();
            return;
        }
        List<String> ask = new ArrayList<>();
        ask.add(Manifest.permission.ACCESS_FINE_LOCATION);
        ask.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        // Asked along with location; a "no" to notifications does not stop the tracker.
        if (Build.VERSION.SDK_INT >= 33) ask.add(Manifest.permission.POST_NOTIFICATIONS);
        requestPermissions(ask.toArray(new String[0]), ASK);
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        if (request != ASK) return;
        if (TrackService.allowed(this)) {
            locationSwitch();
            return;
        }
        show("Location is not allowed",
                "Open settings, tap Permissions, then Location. Choose \"Allow only while using the app\" and turn on \"Use precise location\".",
                "Open settings", () -> leaveFor(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))),
                "Not now", this::finish);
    }

    private void locationSwitch() {
        if (TrackService.switchedOn(this)) {
            pair();
            return;
        }
        show("Turn on location", "The phone's location switch is off.",
                "Turn on", () -> leaveFor(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)), "Not now", this::finish);
    }

    private void leaveFor(Intent settings) {
        try {
            startActivity(settings);
            waiting = true;
        } catch (RuntimeException e) {
            Toast.makeText(this, "Open the phone's Settings by hand.", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!waiting) return;
        waiting = false;
        if (TrackService.allowed(this)) locationSwitch();
    }

    private void pair() {
        if (again) {
            start();
            return;
        }
        show("Turning on location…", "One moment.", null, null, null, null);
        final TrackApi api = new TrackApi(TrackService.baseUrl(this));
        final String using = code;
        final String device = device();
        new Thread(() -> {
            JSONObject got = null;
            String problem = "Check your internet, then tap Start on your Attendance page again.";
            try {
                TrackApi.Reply r = api.pair(using, device);
                if (r.status == 201 && !r.body.optString("token").isEmpty()) got = r.body;
                else if (!r.body.optString("message").isEmpty()) problem = r.body.optString("message");
            } catch (Exception ignored) {
                // No network: the message above says it.
            }
            final JSONObject reply = got;
            final String message = problem;
            runOnUiThread(() -> {
                if (isFinishing()) return;
                if (reply == null) show("Location is not on yet", message, "OK", this::finish, null, null);
                else paired(reply);
            });
        }, "track-pair").start();
    }

    private void paired(JSONObject reply) {
        final String name = reply.optString("name");
        Runnable go = () -> {
            Store s = Store.get(this);
            s.agree(name);
            s.begin(reply.optString("token"), reply);
            start();
        };
        if (name.equals(Store.get(this).agreedFor())) go.run();
        else show("Start for " + name + "?", "This phone will send " + name + "'s location while on duty.", "Yes, start", go, "Cancel", this::finish);
    }

    private void start() {
        Intent i = new Intent(this, TrackService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (RuntimeException e) {
            show("Location is not on yet", "The phone did not allow it. Tap Start on your Attendance page again.", "OK", this::finish, null, null);
            return;
        }
        Notices.clearContinue(this);
        batterySetting();
    }

    /** Many phones close apps that run in the background. Asked until allowed, never forced. */
    @SuppressLint("BatteryLife")
    private void batterySetting() {
        if (Build.VERSION.SDK_INT < 23 || ((PowerManager) getSystemService(POWER_SERVICE)).isIgnoringBatteryOptimizations(getPackageName())) {
            Toast.makeText(this, "Location is on until you log out", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }
        String brand = Build.MANUFACTURER.toLowerCase(Locale.ROOT);
        String more = brand.matches("xiaomi|redmi|poco|vivo|iqoo|oppo|realme|oneplus|huawei|honor|infinix|tecno.*|itel")
                ? "\n\nOn this phone also open Settings > Apps > " + getString(R.string.app_name) + " and turn on \"Autostart\" and \"Allow background activity\", if you see them." : "";
        show("Location is on",
                "It stops when you log out. So that the phone does not close it by mistake, tap Allow on the next question." + more,
                "Next", () -> {
                    leaveFor(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                    finish();
                }, "Skip", this::finish);
    }

    private String device() {
        String version = "";
        try {
            version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException ignored) {
            // Our own package is always there.
        }
        String d = Build.MANUFACTURER + " " + Build.MODEL + ", Android " + Build.VERSION.RELEASE + ", app " + version;
        return d.length() > 200 ? d.substring(0, 200) : d;
    }

    /* ---------------------------------------------------------------- the window */

    private void show(String title, String text, String yes, Runnable onYes, String no, Runnable onNo) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(20), dp(20), dp(20), dp(12));

        TextView t = new TextView(this);
        t.setText(title);
        t.setTextSize(20);
        t.setTextColor(0xFF1D6FF2);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(t);

        TextView p = new TextView(this);
        p.setText(text);
        p.setTextSize(16);
        p.setPadding(0, dp(12), 0, dp(12));
        // The text scrolls and the buttons stay on screen on small phones and with large type.
        ScrollView scroll = new ScrollView(this);
        scroll.addView(p);
        box.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.END);
        if (no != null) row.addView(button(no, onNo, false));
        if (yes != null) row.addView(button(yes, onYes, true));
        box.addView(row);
        setContentView(box, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    private Button button(String label, Runnable onTap, boolean main) {
        Button b = new Button(this, null, android.R.attr.borderlessButtonStyle);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(16);
        b.setMinHeight(dp(48));
        b.setTypeface(main ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        b.setTextColor(main ? 0xFF1D6FF2 : 0xFF5B6B82);
        b.setOnClickListener(v -> onTap.run());
        return b;
    }

    private int dp(int n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }
}
