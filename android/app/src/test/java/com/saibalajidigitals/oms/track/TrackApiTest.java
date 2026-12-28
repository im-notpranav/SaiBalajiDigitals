package com.saibalajidigitals.oms.track;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Scanner;
import java.util.zip.GZIPInputStream;

/** The phone's side of the two server calls, against a small server in this test. */
public class TrackApiTest {
    private ServerSocket server;
    private TrackApi api;
    private volatile String seenAuth, seenBody, reply = "{\"active\":true}";
    private volatile int status = 200;

    @Before
    public void up() throws Exception {
        server = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());
        new Thread(this::serve).start();
        api = new TrackApi("http://127.0.0.1:" + server.getLocalPort());
    }

    /** One request per connection: headers, then a body of the length they give. */
    private void serve() {
        while (!server.isClosed()) {
            try (Socket s = server.accept()) {
                DataInputStream in = new DataInputStream(s.getInputStream());
                int length = 0;
                for (String line; !(line = in.readLine()).isEmpty(); ) {
                    if (line.startsWith("Authorization: ")) seenAuth = line.substring(15);
                    if (line.startsWith("Content-Length: ")) length = Integer.parseInt(line.substring(16));
                }
                byte[] zipped = new byte[length];
                in.readFully(zipped);
                try (Scanner text = new Scanner(new GZIPInputStream(new ByteArrayInputStream(zipped)), "UTF-8")) {
                    seenBody = text.useDelimiter("\\A").next();
                }
                byte[] out = reply.getBytes(StandardCharsets.UTF_8);
                s.getOutputStream().write(("HTTP/1.1 " + status + " X\r\nConnection: close\r\nContent-Length: " + out.length + "\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                s.getOutputStream().write(out);
            } catch (IOException e) {
                return; // The test is over.
            }
        }
    }

    @After
    public void down() throws Exception {
        server.close();
    }

    @Test
    public void sendsZippedPointsWithTheToken() throws Exception {
        TrackApi.Reply r = api.points("secret", new JSONObject().put("points", new JSONArray().put(new JSONObject().put("t", 1))));
        assertEquals("Bearer secret", seenAuth);
        assertEquals(1, new JSONObject(seenBody).getJSONArray("points").length());
        assertTrue(r.status == 200 && r.body.getBoolean("active"));
    }

    @Test
    public void readsARefusalAndSurvivesAStrangePage() throws Exception {
        status = 403;
        reply = "{\"active\":false}";
        assertFalse(api.points("old", new JSONObject()).body.getBoolean("active"));
        status = 200;
        reply = "<html>Sign in to this Wi-Fi</html>";
        assertFalse(api.points("t", new JSONObject()).body.has("active"));
    }
}
