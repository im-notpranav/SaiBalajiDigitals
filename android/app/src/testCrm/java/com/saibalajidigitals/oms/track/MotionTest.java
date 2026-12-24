package com.saibalajidigitals.oms.track;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class MotionTest {
    private static final double LAT = 17.385, LNG = 78.4867, M = 1 / 111_195.0;

    private static Motion.Fix at(double min, double northM, float acc) {
        return new Motion.Fix((long) (min * 60_000), LAT + northM * M, LNG, acc, false);
    }

    private static Motion motion() {
        return new Motion(240_000, 60);
    }

    @Test
    public void drivingNeverRests() {
        Motion m = motion();
        for (int i = 0; i < 30; i++) assertNull(m.restingPlace(at(i, i * 400, 10)));
    }

    @Test
    public void slowWalkingNeverRests() {
        Motion m = motion();
        for (int i = 0; i < 30; i++) assertNull("minute " + i, m.restingPlace(at(i, i * 45, 10)));
    }

    @Test
    public void restsFourMinutesAfterArriving() {
        Motion m = motion();
        for (int i = 0; i < 5; i++) assertNull(m.restingPlace(at(i, i * 400, 10)));
        // At the store from minute 5, with GPS wandering indoors.
        double[] wander = {2000, 2030, 1985, 2045};
        for (int i = 0; i < 4; i++) assertNull(m.restingPlace(at(5 + i, wander[i], i == 2 ? 6 : 35)));
        Motion.Fix rest = m.restingPlace(at(9, 2010, 40));
        assertNotNull(rest);
        // The best reading gives the place, the latest its time.
        assertEquals(6, rest.acc, 0);
        assertEquals(9 * 60_000, rest.t);
    }

    @Test
    public void aTrafficLightIsNotARest() {
        Motion m = motion();
        double[] metres = {0, 500, 500, 502, 900, 1400, 1900};
        for (int i = 0; i < metres.length; i++) assertNull(m.restingPlace(at(i, metres[i], 8)));
    }

    @Test
    public void leavingNeedsMoreThanTheErrorOfTheCheck() {
        Motion.Fix rest = at(0, 0, 10);
        assertFalse("walking about the store", Motion.hasLeft(rest, at(5, 60, 20), 100));
        assertFalse("a rough Wi-Fi place", Motion.hasLeft(rest, at(5, 130, 120), 100));
        assertTrue("down the road", Motion.hasLeft(rest, at(5, 300, 40), 100));
        assertTrue("far off, roughly known", Motion.hasLeft(rest, at(5, 900, 150), 100));
    }

    @Test
    public void metresAreMetres() {
        assertEquals(1000, Motion.metres(at(0, 0, 1), at(0, 1000, 1)), 2);
    }
}
