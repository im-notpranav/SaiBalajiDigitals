package com.saibalajidigitals.oms.track;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.zip.GZIPOutputStream;

/** The two calls to the server. Android's own HTTP client: no library to add to the APK. */
final class TrackApi {
    static final class Reply {
        final int status;
        final JSONObject body;

        Reply(int status, JSONObject body) {
            this.status = status;
            this.body = body;
        }
    }

    private final String base;

    TrackApi(String base) {
        this.base = base;
    }

    Reply pair(String code, String device) throws IOException, JSONException {
        return post("/pair", null, new JSONObject().put("code", code).put("device", device));
    }

    Reply points(String token, JSONObject batch) throws IOException {
        return post("/points", token, batch);
    }

    /** Compressed, so the radio is on for as short a time as possible. */
    private Reply post(String path, String token, JSONObject json) throws IOException {
        ByteArrayOutputStream zipped = new ByteArrayOutputStream();
        try (OutputStream z = new GZIPOutputStream(zipped)) {
            z.write(json.toString().getBytes(StandardCharsets.UTF_8));
        }
        HttpURLConnection c = (HttpURLConnection) new URL(base + path).openConnection();
        try {
            c.setConnectTimeout(15_000);
            c.setReadTimeout(20_000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Content-Encoding", "gzip");
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            c.setFixedLengthStreamingMode(zipped.size());
            try (OutputStream out = c.getOutputStream()) {
                zipped.writeTo(out);
            }
            int status = c.getResponseCode();
            return new Reply(status, parse(status < 400 ? c.getInputStream() : c.getErrorStream()));
        } finally {
            c.disconnect();
        }
    }

    /** A page that is not ours (a Wi-Fi sign-in page, say) reads as an empty reply. */
    private static JSONObject parse(InputStream in) throws IOException {
        if (in == null) return new JSONObject();
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        for (int n; (n = in.read(buf)) > 0 && all.size() < 100_000; ) all.write(buf, 0, n);
        try {
            return new JSONObject(new String(all.toByteArray(), StandardCharsets.UTF_8));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }
}
