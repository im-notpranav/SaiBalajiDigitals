package com.saibalajidigitals.oms.track;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import android.hardware.TriggerEvent;
import android.hardware.TriggerEventListener;
import android.location.Location;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import com.google.android.gms.location.CurrentLocationRequest;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import com.saibalajidigitals.oms.R;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;

/**
 * Follows a field person from the attendance login to the logout, using as little battery as it can.
 *
 *  MOVING: a GPS point a minute, handed over in batches so the phone sleeps in between.
 *  STILL:  GPS off. The phone's own movement sensor (its "significant motion" sensor, which works
 *          while everything else sleeps) wakes us. Someone walking about inside a store sets it off
 *          too, so a rough Wi-Fi and mobile-network check comes first, and GPS starts only once
 *          they have really left. Those checks grow further apart, up to five minutes.
 *
 * There is no running timer and no lasting wake lock: between events the phone may sleep fully.
 * Everything but the sending itself happens on one thread, so the fields need no locking.
 */
public class TrackService extends Service {
    private static final String TAG = "SBDTrack";
    private static final long MIN = 60_000;
    private static final int BATCH_ROWS = 300;
    /** Without a movement sensor (some cheap phones) the rough check runs on this clock instead. */
    private static final long CHECK_WITHOUT_SENSOR = 5 * MIN;

    /** Set while the service lives; the alarm uses it to know. */
    static volatile TrackService running;

    private Store store;
    private HandlerThread thread;
    private Handler work;
    private PowerManager.WakeLock wake;
    private long heldUntil;
    private FusedLocationProviderClient fused;
    private SensorManager sensors;
    private Sensor motionSensor;
    private TrackApi api;

    private boolean started, ended, moving, checking, armed, sending, sendAgain;
    private Motion motion;
    private Motion.Fix rest, lastKept;
    private long lastFixAt, lastSentAt, lastTryAt, lastCheckAt, checkGap, nextCheckAt;
    private int failures;
    /** The shift being followed. */
    private String following;

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    @Override
    public void onCreate() {
        store = Store.get(this);
        thread = new HandlerThread("track");
        thread.start();
        work = new Handler(thread.getLooper());
        wake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sbd:track");
        wake.setReferenceCounted(false);
        fused = LocationServices.getFusedLocationProviderClient(this);
        sensors = (SensorManager) getSystemService(SENSOR_SERVICE);
        motionSensor = sensors.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION);
        api = new TrackApi(baseUrl(this));
    }

    static String baseUrl(Context c) {
        return "https://" + c.getString(R.string.host) + "/api/track";
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        // No intent: Android brought a killed service back by itself, in the background, where it
        // may not use location with "While using the app". Only a tap can start it again.
        boolean mayStart = i != null || Build.VERSION.SDK_INT < 29;
        try {
            if (!mayStart) throw new IllegalStateException("restarted in the background");
            if (Build.VERSION.SDK_INT >= 29) startForeground(Notices.RUNNING, Notices.running(this, store.name()), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(Notices.RUNNING, Notices.running(this, store.name()));
        } catch (RuntimeException e) {
            Log.w(TAG, "cannot start here", e);
            if (store.onDuty()) Notices.askToContinue(this);
            stopSelf();
            return START_NOT_STICKY;
        }
        running = this;
        work.post(() -> {
            if (!started) {
                started = true;
                registerReceiver(switchChanged, new IntentFilter(LocationManager.PROVIDERS_CHANGED_ACTION), null, work);
            } else if (ended) {
                return;
            }
            if (checkOver()) return;
            // A new login while the last one's tracker was still running starts afresh.
            String token = store.token();
            if (!token.equals(following)) {
                following = token;
                rest = lastKept = null;
                fused.removeLocationUpdates(onPoints);
                startMoving();
            }
            send();
        });
        return START_STICKY;
    }

    /** The location switch was turned on or off: tell the office, and pick up again when it is back. */
    private final BroadcastReceiver switchChanged = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            if (ended) return;
            if (locationOk() && !moving) startMoving();
            send();
        }
    };

    /** The alarm went off. Safe from any thread. */
    void wake() {
        hold(20_000);
        work.post(this::onWake);
    }

    private void onWake() {
        if (ended || checkOver()) return;
        long now = System.currentTimeMillis();
        if (moving) {
            // No point for a while: indoors with no sky, or location is off. Stop the GPS searching.
            if (now - lastFixAt > 2 * batchMs() + 4 * MIN) startResting(lastKept);
        } else if (nextCheckAt > 0 && now >= nextCheckAt) {
            check();
        }
        boolean due = now - lastSentAt >= (moving ? sendEveryMs() : heartbeatMs());
        if (failures > 0 ? now - lastTryAt >= retryMs() : due) send();
        schedule();
    }

    /* ---------------------------------------------------------------- moving */

    private final LocationCallback onPoints = new LocationCallback() {
        @Override
        public void onLocationResult(LocationResult r) {
            hold(10_000);
            for (Location l : r.getLocations()) if (moving) take(fixOf(l));
            if (ended || checkOver()) return;
            long now = System.currentTimeMillis();
            if (moving && now - lastSentAt >= sendEveryMs() && (failures == 0 || now - lastTryAt >= retryMs())) send();
            schedule();
        }
    };

    @SuppressLint("MissingPermission")
    private void startMoving() {
        disarm();
        moving = true;
        nextCheckAt = 0;
        lastFixAt = System.currentTimeMillis();
        motion = new Motion(store.setting("still_after_s", 240, 120, 1800) * 1000, store.setting("still_radius_m", 60, 20, 300));
        if (allowed()) {
            long every = store.setting("move_every_s", 60, 15, 3600) * 1000;
            fused.requestLocationUpdates(
                    new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, every)
                            // Another app's GPS (Maps, say) gives us extra points at no cost.
                            .setMinUpdateIntervalMillis(every / 2)
                            .setMaxUpdateDelayMillis(batchMs())
                            .setWaitForAccurateLocation(false)
                            .build(),
                    onPoints,
                    thread.getLooper());
        }
        schedule();
    }

    private void take(Motion.Fix f) {
        lastFixAt = System.currentTimeMillis();
        if (f.acc > Motion.ROUGH_M) return;
        Motion.Fix place = motion.restingPlace(f);
        if (place != null) {
            store.add(place, true);
            lastKept = place;
            startResting(place);
            send();
        } else if (lastKept == null || Motion.metres(lastKept, f) >= Motion.SAME_SPOT_M) {
            keep(f);
        }
    }

    private void keep(Motion.Fix f) {
        store.add(f, false);
        lastKept = f;
    }

    /* ---------------------------------------------------------------- still */

    private void startResting(Motion.Fix place) {
        fused.removeLocationUpdates(onPoints);
        moving = false;
        rest = place;
        checkGap = MIN;
        lastCheckAt = System.currentTimeMillis();
        arm();
        schedule();
    }

    private final TriggerEventListener onMotion = new TriggerEventListener() {
        @Override
        public void onTrigger(TriggerEvent e) {
            hold(10_000);
            work.post(() -> {
                armed = false;
                if (ended || moving) return;
                long now = System.currentTimeMillis();
                nextCheckAt = Math.max(now, lastCheckAt + checkGap);
                if (nextCheckAt == now) check();
                else schedule();
            });
        }
    };

    private void arm() {
        nextCheckAt = 0;
        armed = motionSensor != null && sensors.requestTriggerSensor(onMotion, motionSensor);
        if (!armed) nextCheckAt = System.currentTimeMillis() + Math.max(CHECK_WITHOUT_SENSOR, checkGap);
    }

    private void disarm() {
        if (armed) sensors.cancelTriggerSensor(onMotion, motionSensor);
        armed = false;
    }

    /** Has the person really left? Asks Wi-Fi and the mobile network first, GPS only if they do not know. */
    private void check() {
        if (checking || moving || ended) return;
        nextCheckAt = 0;
        lastCheckAt = System.currentTimeMillis();
        if (!locationOk()) {
            stayed(5 * MIN);
            return;
        }
        checking = true;
        place(Priority.PRIORITY_BALANCED_POWER_ACCURACY, 20_000, rough -> {
            if (rough != null && rough.acc <= Motion.ROUGH_M) {
                decide(rough, 5 * MIN);
                return;
            }
            // Costs more, so where only GPS knows (no Wi-Fi around) the checks go further apart.
            place(Priority.PRIORITY_HIGH_ACCURACY, 30_000, exact -> decide(exact, 10 * MIN));
        });
    }

    private void decide(Motion.Fix f, long longestGap) {
        checking = false;
        if (ended || moving) return;
        if (f != null && f.acc <= Motion.ROUGH_M) {
            if (rest == null) {
                // The first place known at all this shift: they are here, not leaving.
                rest = f;
                lastKept = f;
                store.add(f, true);
            } else if (Motion.hasLeft(rest, f, store.setting("leave_m", 100, 50, 500))) {
                keep(f);
                startMoving();
                return;
            }
        }
        stayed(longestGap);
    }

    private void stayed(long longestGap) {
        checkGap = Math.min(longestGap, checkGap + MIN);
        arm();
        schedule();
    }

    private interface Found {
        void at(Motion.Fix f);
    }

    /** One place, or null when the time runs out. */
    @SuppressLint("MissingPermission")
    private void place(int priority, long forMs, Found done) {
        hold(forMs + 5_000);
        fused.getCurrentLocation(new CurrentLocationRequest.Builder().setPriority(priority).setMaxUpdateAgeMillis(30_000).setDurationMillis(forMs).build(), null)
                .addOnCompleteListener(work::post, t -> done.at(t.isSuccessful() && t.getResult() != null ? fixOf(t.getResult()) : null));
    }

    @SuppressWarnings("deprecation")
    private static Motion.Fix fixOf(Location l) {
        boolean mock = Build.VERSION.SDK_INT >= 31 ? l.isMock() : l.isFromMockProvider();
        return new Motion.Fix(l.getTime(), l.getLatitude(), l.getLongitude(), l.hasAccuracy() ? l.getAccuracy() : 999, mock);
    }

    /* ---------------------------------------------------------------- sending */

    /** Sends what waits, on a thread of its own; asked again meanwhile, it runs once more after. */
    private void send() {
        if (ended) return;
        if (sending) {
            sendAgain = true;
            return;
        }
        lastTryAt = System.currentTimeMillis();
        if (!online()) {
            failures++;
            schedule();
            return;
        }
        sending = true;
        hold(60_000);
        final JSONObject about = about();
        new Thread(() -> {
            Boolean active = null;
            try {
                active = sendAll(store, api, about);
            } catch (Exception e) {
                Log.i(TAG, "not sent, will try again: " + e);
            }
            final Boolean result = active;
            work.post(() -> sent(result));
        }, "track-send").start();
    }

    private void sent(Boolean active) {
        sending = false;
        if (ended) return;
        if (active == null) {
            failures++;
        } else {
            failures = 0;
            lastSentAt = System.currentTimeMillis();
            if (!active) {
                ended = true;
                stopSensing();
                close();
                return;
            }
        }
        boolean again = sendAgain;
        sendAgain = false;
        if (again && active != null) {
            send();
            return;
        }
        schedule();
        if (!checking) release();
    }

    /**
     * Points left from earlier shifts first, then this one's. Returns whether this shift goes on:
     * false once the person has logged out, another phone took over, or the day's limit passed.
     */
    private static boolean sendAll(Store store, TrackApi api, JSONObject about) throws IOException, JSONException {
        for (String old; (old = store.leftoverToken()) != null; ) sendShift(store, api, old, about);
        String token = store.token();
        if (token == null) return false;
        // Started again on this phone meanwhile: the old token's "stop" is not for the new one.
        return sendShift(store, api, token, about) || !token.equals(store.token());
    }

    private static boolean sendShift(Store store, TrackApi api, String token, JSONObject about) throws IOException, JSONException {
        for (;;) {
            JSONArray points = new JSONArray();
            long upTo = store.waiting(token, BATCH_ROWS, points);
            TrackApi.Reply r = api.points(token, new JSONObject(about.toString()).put("now", System.currentTimeMillis()).put("points", points));
            boolean ours = r.body.has("active");
            if (r.status == 403 && ours) {
                store.discard(token);
                return false;
            }
            // 400: the server will never take this batch, and keeping it would block all later ones.
            boolean refused = r.status == 400 && points.length() > 0;
            if (!refused && !(r.status == 200 && ours)) throw new IOException("HTTP " + r.status);
            if (upTo > 0) store.sent(token, upTo);
            if (refused) continue;
            boolean active = r.body.optBoolean("active");
            if (active && token.equals(store.token())) store.keep(r.body);
            if (points.length() < BATCH_ROWS) return active;
        }
    }

    private JSONObject about() {
        JSONObject o = new JSONObject();
        try {
            o.put("state", moving ? "MOVING" : "STILL").put("location_ok", locationOk());
            o.put("power_saver", ((PowerManager) getSystemService(POWER_SERVICE)).isPowerSaveMode());
            Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (b != null) {
                int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                if (level >= 0 && scale > 0) o.put("battery", Math.min(100, level * 100 / scale));
                o.put("charging", b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0);
            }
        } catch (JSONException e) {
            Log.w(TAG, "about", e);
        }
        return o;
    }

    /* ---------------------------------------------------------------- the end */

    /**
     * At the day's limit GPS stops whether or not the server can be reached. Points that cannot be
     * sent now wait on the phone for the next shift.
     */
    private boolean checkOver() {
        if (store.onDuty()) return false;
        stopSensing();
        if (sending) {
            schedule();
            return true;
        }
        ended = true;
        if (store.token() == null || !online()) {
            close();
            return true;
        }
        hold(60_000);
        final JSONObject about = about();
        new Thread(() -> {
            try {
                sendAll(store, api, about);
            } catch (Exception e) {
                Log.i(TAG, "last points wait for the next shift: " + e);
            }
            work.post(this::close);
        }, "track-send").start();
        return true;
    }

    private void stopSensing() {
        fused.removeLocationUpdates(onPoints);
        disarm();
        moving = false;
        nextCheckAt = 0;
    }

    @SuppressWarnings("deprecation")
    private void close() {
        alarms().cancel(alarm());
        store.end();
        Notices.clearContinue(this);
        running = null;
        release();
        stopForeground(true);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = null;
        stopSensing();
        try {
            unregisterReceiver(switchChanged);
        } catch (IllegalArgumentException ignored) {
            // Never registered.
        }
        release();
        thread.quitSafely();
    }

    /* ---------------------------------------------------------------- small things */

    /**
     * One alarm for whatever comes next. It is inexact, so Android lines it up with other apps'
     * alarms and the phone wakes once for all of them. It also outlives a killed app, and then asks
     * the person to turn location on again (WakeReceiver).
     */
    private void schedule() {
        if (ended) return;
        long now = System.currentTimeMillis();
        long next;
        if (failures > 0) next = lastTryAt + retryMs();
        else if (lastSentAt == 0) next = now + 5 * MIN;
        // While moving, the points themselves wake us; the alarm is only there in case they stop.
        else next = lastSentAt + (moving ? Math.max(sendEveryMs(), 10 * MIN) : heartbeatMs());
        if (nextCheckAt > 0) next = Math.min(next, nextCheckAt);
        next = Math.max(Math.min(next, store.stopAt()), now + 30_000);
        if (Build.VERSION.SDK_INT >= 23) alarms().setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm());
        else alarms().set(AlarmManager.RTC_WAKEUP, next, alarm());
    }

    private AlarmManager alarms() {
        return (AlarmManager) getSystemService(ALARM_SERVICE);
    }

    private PendingIntent alarm() {
        return PendingIntent.getBroadcast(this, 0, new Intent(this, WakeReceiver.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private long batchMs() {
        return store.setting("batch_s", 180, 0, 1800) * 1000;
    }

    private long sendEveryMs() {
        return store.setting("upload_every_s", 300, 60, 3600) * 1000;
    }

    private long heartbeatMs() {
        return store.setting("heartbeat_s", 1800, 600, 7200) * 1000;
    }

    /** 5, 10, 15… minutes, up to half an hour: no network is no reason to keep waking the phone. */
    private long retryMs() {
        return Math.min(30, 5L * failures) * MIN;
    }

    /** Keeps the processor awake for at most this long; never shortens a longer hold. */
    private synchronized void hold(long ms) {
        long until = SystemClock.elapsedRealtime() + ms;
        if (wake.isHeld() && until <= heldUntil) return;
        heldUntil = until;
        wake.acquire(ms);
    }

    private synchronized void release() {
        heldUntil = 0;
        if (wake.isHeld()) wake.release();
    }

    private boolean allowed() {
        return allowed(this);
    }

    static boolean allowed(Context c) {
        return c.checkPermission(Manifest.permission.ACCESS_FINE_LOCATION, android.os.Process.myPid(), android.os.Process.myUid()) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean locationOk() {
        return allowed() && switchedOn(this);
    }

    static boolean switchedOn(Context c) {
        LocationManager m = (LocationManager) c.getSystemService(LOCATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 28) return m.isLocationEnabled();
        return m.isProviderEnabled(LocationManager.GPS_PROVIDER) || m.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
    }

    @SuppressWarnings("deprecation")
    private boolean online() {
        NetworkInfo n = ((ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE)).getActiveNetworkInfo();
        return n != null && n.isConnected();
    }
}
