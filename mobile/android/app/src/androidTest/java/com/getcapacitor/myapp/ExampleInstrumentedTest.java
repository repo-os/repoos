package com.getcapacitor.myapp;

import static org.junit.Assert.*;

import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.espresso.web.sugar.Web.onWebView;
import androidx.test.espresso.web.assertion.WebViewAssertions.webMatches;
import androidx.test.espresso.web.matcher.DomMatchers.getTitle;
import androidx.test.core.app.ActivityScenario;
import org.repoos.mobile.MainActivity;
import org.hamcrest.Matchers.containsString;
import org.junit.Test;
import org.junit.Ignore;
import org.junit.runner.RunWith;

/**
 * Instrumented test, which will execute on an Android device.
 *
 * @see <a href="http://d.android.com/tools/testing">Testing documentation</a>
 */
@RunWith(AndroidJUnit4.class)
public class ExampleInstrumentedTest {

    @Test
    public void nativeShellLoadsInTheAndroidWebView() throws Exception {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();

        assertEquals("org.repoos.mobile.dev", appContext.getPackageName());
        ActivityScenario.launch(MainActivity.class);
        onWebView()
            .withNoTimeout()
            .check(webMatches(getTitle(), containsString("RepoOS Hub")));
    }

    @Ignore("The Android bridge-denial contract is exercised by the Appium hostile-origin scenario; this generated Capacitor app has no custom Java bridge to unit-test.")
    @Test
    public void hostileOriginCannotInvokePrivilegedCapacitorApis() {
        fail("Run mobile/tests/native/picker.spec.ts against the packaged isolated InAppBrowser on an emulator.");
    }

    @Ignore("Biometric prompts require an enrolled emulator; the deterministic Appium scenario owns the device interaction.")
    @Test
    public void biometricLockRejectsFailureAndAcceptsEnrolledSuccess() {
        fail("Run the Appium biometric scenario with an enrolled Android emulator fingerprint.");
    }
}
