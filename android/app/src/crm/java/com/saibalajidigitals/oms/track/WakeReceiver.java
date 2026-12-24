package com.saibalajidigitals.oms.track;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * The tracker's alarm, and the phone starting up. If the tracker should be running and is not (the
 * phone was restarted, or its battery saver killed the app), Android does not let it use location
 * again from the background, so the person is asked to tap a notification.
 */
public class WakeReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        TrackService running = TrackService.running;
        if (running != null) running.wake();
        else if (Store.get(c).onDuty()) Notices.askToContinue(c);
    }
}
