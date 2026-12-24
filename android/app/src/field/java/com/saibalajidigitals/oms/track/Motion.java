package com.saibalajidigitals.oms.track;

import java.util.ArrayList;
import java.util.List;

/**
 * Decides when the person has come to rest and when they have really left. Plain Java with no
 * Android in it, so it is tested on the computer (src/testField).
 *
 * This is where the battery is saved: GPS runs only between "left" and "at rest".
 */
final class Motion {
    static final class Fix {
        final long t;
        final double lat, lng;
        final float acc;
        final boolean mock;

        Fix(long t, double lat, double lng, float acc, boolean mock) {
            this.t = t;
            this.lat = lat;
            this.lng = lng;
            this.acc = acc;
            this.mock = mock;
        }
    }

    /** A place worse than this says too little to draw or decide on. */
    static final float ROUGH_M = 150;
    /** Points closer than this to the last kept one (a traffic light) are not worth sending. */
    static final double SAME_SPOT_M = 15;

    private final long stillAfterMs;
    private final double radiusM;
    private final List<Fix> recent = new ArrayList<>();

    Motion(long stillAfterMs, double radiusM) {
        this.stillAfterMs = stillAfterMs;
        this.radiusM = radiusM;
    }

    /**
     * Takes the next point while moving. Returns the resting place once every point of the last
     * few minutes lies within the radius, or null while still under way.
     */
    Fix restingPlace(Fix f) {
        recent.add(f);
        // Keep just enough history: one point at or before the start of the time looked at.
        while (recent.size() > 1 && recent.get(1).t <= f.t - stillAfterMs) recent.remove(0);
        if (recent.get(0).t > f.t - stillAfterMs) return null;
        Fix best = f;
        for (Fix r : recent) if (r.acc < best.acc) best = r;
        for (Fix r : recent) {
            // Indoors GPS wanders; a point counts as inside if its own error could explain it.
            if (metres(best, r) - Math.min(r.acc, radiusM) > radiusM) return null;
        }
        return new Fix(f.t, best.lat, best.lng, best.acc, best.mock);
    }

    /** True when a check made at rest shows real travel, beyond what its own error could explain. */
    static boolean hasLeft(Fix rest, Fix now, double leaveM) {
        double d = metres(rest, now);
        return d > leaveM && d - now.acc > leaveM / 3;
    }

    static double metres(Fix a, Fix b) {
        double la1 = Math.toRadians(a.lat), la2 = Math.toRadians(b.lat);
        double s = Math.sin((la2 - la1) / 2), g = Math.sin(Math.toRadians(b.lng - a.lng) / 2);
        double h = s * s + Math.cos(la1) * Math.cos(la2) * g * g;
        return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
    }
}
