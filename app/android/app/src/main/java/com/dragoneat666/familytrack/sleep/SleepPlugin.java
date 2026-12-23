package com.dragoneat666.familytrack.sleep;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * Sleep sounds from the app (app/src/sleep/player.js): see SleepService.
 *  - play({ sounds: [{ key, url, label, bytes, volume }], headers, stopAt }):
 *    the whole mix; call again to change it (sounds already playing carry on).
 *  - stop(), status(): { playing, keys, loading, errors, stopAt }.
 *  - "state" events whenever that changes.
 *  - batteryStatus(): { unrestricted } and askBattery(): Android's "let this
 *    app run in the background" question, so it's never put to sleep.
 */
@CapacitorPlugin(name = "FamilySleep")
public class SleepPlugin extends Plugin {
    @Override
    public void load() {
        SleepService.listener = (state) -> {
            try {
                notifyListeners("state", JSObject.fromJSONObject(state));
            } catch (Exception ignored) { }
        };
    }

    @Override
    protected void handleOnDestroy() {
        SleepService.listener = null;
    }

    @PluginMethod
    public void play(PluginCall call) {
        try {
            JSONObject o = new JSONObject(call.getData().toString());
            Intent i = new Intent(getContext(), SleepService.class).setAction(SleepService.ACTION_PLAY).putExtra(SleepService.EXTRA_JSON, o.toString());
            ContextCompat.startForegroundService(getContext(), i);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "Couldn't play" : e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (SleepService.running != null) {
            getContext().startService(new Intent(getContext(), SleepService.class).setAction(SleepService.ACTION_STOP));
        }
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(SleepService.state(SleepService.running)));
        } catch (Exception e) {
            call.reject("No status");
        }
    }

    @PluginMethod
    public void batteryStatus(PluginCall call) {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        JSObject o = new JSObject();
        o.put("unrestricted", pm == null || pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        call.resolve(o);
    }

    @PluginMethod
    public void askBattery(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            // Some tablets don't have that screen: the battery settings list instead.
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }
}
