package com.saibalajidigitals.oms.track;

import android.annotation.SuppressLint;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;

/**
 * What the tracker keeps on the phone: this shift's token and settings, and points not yet sent.
 * Each point carries the token of its own shift, so points left over from a day without network
 * still reach the right day later.
 */
final class Store extends SQLiteOpenHelper {
    /** Many days of points; the oldest go first if the phone is never online. */
    private static final int MAX_ROWS = 10_000;

    @SuppressLint("StaticFieldLeak") // Holds the application, which lives as long as we do.
    private static Store instance;
    private final SharedPreferences prefs;

    static synchronized Store get(Context c) {
        if (instance == null) instance = new Store(c.getApplicationContext());
        return instance;
    }

    private Store(Context c) {
        super(c, "track.db", null, 1);
        prefs = c.getSharedPreferences("track", Context.MODE_PRIVATE);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE point (id INTEGER PRIMARY KEY, token TEXT NOT NULL, t INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, acc REAL NOT NULL, stop INTEGER NOT NULL, mock INTEGER NOT NULL)");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int from, int to) {}

    /* ---------------------------------------------------------------- the shift */

    String token() {
        return prefs.getString("token", null);
    }

    String name() {
        return prefs.getString("name", "");
    }

    long stopAt() {
        return prefs.getLong("stopAt", 0);
    }

    boolean onDuty() {
        return token() != null && System.currentTimeMillis() < stopAt();
    }

    /** A setting from the server, held within sane limits so a bad value cannot drain a phone. */
    long setting(String key, long def, long min, long max) {
        return Math.max(min, Math.min(max, prefs.getLong("set." + key, def)));
    }

    @SuppressLint("ApplySharedPref") // The tracker reads it in the next breath, and it must survive a crash.
    void begin(String token, JSONObject reply) {
        int session = reply.optInt("session");
        String old = token();
        // The same shift started again: its unsent points go on under the new token.
        if (old != null && session == prefs.getInt("session", -1)) {
            ContentValues v = new ContentValues();
            v.put("token", token);
            getWritableDatabase().update("point", v, "token = ?", new String[] {old});
        }
        prefs.edit().putString("token", token).putInt("session", session).putString("name", reply.optString("name")).commit();
        keep(reply);
    }

    /** Takes over the stop time and settings that every reply carries. */
    void keep(JSONObject reply) {
        SharedPreferences.Editor e = prefs.edit();
        if (reply.has("stop_in_s")) e.putLong("stopAt", System.currentTimeMillis() + reply.optLong("stop_in_s") * 1000);
        JSONObject s = reply.optJSONObject("settings");
        if (s != null) {
            for (Iterator<String> it = s.keys(); it.hasNext(); ) {
                String k = it.next();
                e.putLong("set." + k, s.optLong(k));
            }
        }
        e.apply();
    }

    void end() {
        prefs.edit().remove("token").remove("stopAt").apply();
    }

    /* ---------------------------------------------------------------- the points */

    void add(Motion.Fix f, boolean stop) {
        String token = token();
        if (token == null) return;
        ContentValues v = new ContentValues();
        v.put("token", token);
        v.put("t", f.t);
        v.put("lat", f.lat);
        v.put("lng", f.lng);
        v.put("acc", f.acc);
        v.put("stop", stop ? 1 : 0);
        v.put("mock", f.mock ? 1 : 0);
        SQLiteDatabase db = getWritableDatabase();
        long id = db.insert("point", null, v);
        if (id > MAX_ROWS) db.delete("point", "id <= ?", new String[] {String.valueOf(id - MAX_ROWS)});
    }

    /** The token of points left from an earlier shift, or null. */
    String leftoverToken() {
        String now = token();
        try (Cursor c = getReadableDatabase().rawQuery("SELECT token FROM point WHERE token <> ? LIMIT 1", new String[] {now == null ? "" : now})) {
            return c.moveToFirst() ? c.getString(0) : null;
        }
    }

    /** Up to `max` waiting points of a shift, oldest first. Returns the last row's number, 0 for none. */
    long waiting(String token, int max, JSONArray into) throws JSONException {
        long last = 0;
        try (Cursor c = getReadableDatabase().rawQuery("SELECT id, t, lat, lng, acc, stop, mock FROM point WHERE token = ? ORDER BY id LIMIT " + max, new String[] {token})) {
            while (c.moveToNext()) {
                last = c.getLong(0);
                JSONObject p = new JSONObject();
                p.put("t", c.getLong(1)).put("lat", c.getDouble(2)).put("lng", c.getDouble(3)).put("acc", Math.round(c.getDouble(4)));
                if (c.getInt(5) == 1) p.put("stop", true);
                if (c.getInt(6) == 1) p.put("mock", true);
                into.put(p);
            }
        }
        return last;
    }

    void sent(String token, long upTo) {
        getWritableDatabase().delete("point", "token = ? AND id <= ?", new String[] {token, String.valueOf(upTo)});
    }

    /** The server no longer knows this shift, so its points have nowhere to go. */
    void discard(String token) {
        getWritableDatabase().delete("point", "token = ?", new String[] {token});
    }

    /* ---------------------------------------------------------------- consent */

    /** Whose location this phone's user agreed to send. A different name is asked about again. */
    String agreedFor() {
        return prefs.getString("agreedFor", null);
    }

    void agree(String name) {
        prefs.edit().putString("agreedFor", name).apply();
    }
}
