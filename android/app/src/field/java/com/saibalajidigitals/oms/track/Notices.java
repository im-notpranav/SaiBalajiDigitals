package com.saibalajidigitals.oms.track;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import com.saibalajidigitals.oms.R;

/** The tracker's two notifications: the quiet one while it runs, and "tap to go on". */
final class Notices {
    static final int RUNNING = 71, CONTINUE = 72;

    private Notices() {}

    private static NotificationManager manager(Context c) {
        return (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private static Notification.Builder builder(Context c, String channel, String title, boolean loud) {
        if (Build.VERSION.SDK_INT < 26) return new Notification.Builder(c);
        NotificationChannel ch = new NotificationChannel(channel, title, loud ? NotificationManager.IMPORTANCE_HIGH : NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        manager(c).createNotificationChannel(ch);
        return new Notification.Builder(c, channel);
    }

    /** Its text never changes: redrawing a notification all day would cost battery for nothing. */
    static Notification running(Context c, String name) {
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        return builder(c, "track", "Location on duty", false)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Location is on while you are on duty")
                .setContentText((name.isEmpty() ? "" : name + ". ") + "It stops when you log out.")
                .setContentIntent(PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .setOngoing(true)
                .setShowWhen(false)
                .build();
    }

    static void askToContinue(Context c) {
        Intent go = new Intent(c, TrackActivity.class).setAction(TrackActivity.CONTINUE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        manager(c).notify(CONTINUE, builder(c, "track_stopped", "Location stopped", true)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Location stopped")
                .setContentText("Tap to turn it on again for today's work.")
                .setContentIntent(PendingIntent.getActivity(c, 1, go, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .setAutoCancel(true)
                .build());
    }

    static void clearContinue(Context c) {
        manager(c).cancel(CONTINUE);
    }
}
