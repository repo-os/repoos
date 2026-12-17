package org.repoos.mobile;

import android.os.Bundle;
import android.os.SystemClock;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // Length of the splash animation (res/drawable/avd_hub_splash.xml, Trace).
    private static final long SPLASH_ANIMATION_MS = 1100;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Must run before super.onCreate. Keeps the system splash up until the Trace animation has finished.
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        final long shownAt = SystemClock.uptimeMillis();
        splash.setKeepOnScreenCondition(() -> SystemClock.uptimeMillis() - shownAt < SPLASH_ANIMATION_MS);
        registerPlugin(HubDevUpdateConfigPlugin.class);
        registerPlugin(HubSystemChromePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
