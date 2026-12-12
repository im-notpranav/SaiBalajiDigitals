package com.saibalajidigitals.oms;

import com.google.androidbrowserhelper.locationdelegation.LocationDelegationExtraCommandHandler;

/**
 * The TWA delegation service (push alerts as this app's own notifications) plus location.
 *
 * Once an app has a delegation service, Chrome asks the app, not itself, whether the site may use
 * the location. Without the location handler that answer is always "no", so the recce form said
 * "Location is blocked" in the app while it worked in Chrome. With it, Android shows its own
 * "Allow SBD OMS to access this device's location?" popup the first time the site asks.
 */
public class DelegationService extends com.google.androidbrowserhelper.trusted.DelegationService {
    @Override
    public void onCreate() {
        super.onCreate();
        registerExtraCommandHandler(new LocationDelegationExtraCommandHandler());
    }
}
