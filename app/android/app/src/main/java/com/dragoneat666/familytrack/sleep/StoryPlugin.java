package com.dragoneat666.familytrack.sleep;

import android.content.Intent;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * Bedtime stories from the app (app/src/sleep/storyPlayer.js): see StoryService.
 *  - play({ key, storyId, profileId, url, bytes, label, sub, headers, posKey, startAt, timerMs })
 *  - pause(), resume(), seek({ ms }), setTimer({ ms }) (0 = no timer), stop()
 *  - status(): { key, storyId, profileId, playing, loading, got, position, duration, stopAt, timerLeft, ended, error }
 *  - position({ posKey }): { ms } where that kid got to in that story.
 *  - "state" events whenever that changes (every second while playing).
 */
@CapacitorPlugin(name = "FamilyStory")
public class StoryPlugin extends Plugin {
    @Override
    public void load() {
        StoryService.listener = (state) -> {
            try {
                notifyListeners("state", JSObject.fromJSONObject(state));
            } catch (Exception ignored) { }
        };
    }

    @Override
    protected void handleOnDestroy() {
        StoryService.listener = null;
    }

    private Intent intent(String action) {
        return new Intent(getContext(), StoryService.class).setAction(action);
    }

    // Only to a story that's there (otherwise there's nothing to do).
    private void send(PluginCall call, Intent i) {
        if (StoryService.running != null) getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void play(PluginCall call) {
        try {
            JSONObject o = new JSONObject(call.getData().toString());
            ContextCompat.startForegroundService(getContext(), intent(StoryService.ACTION_PLAY).putExtra(StoryService.EXTRA_JSON, o.toString()));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "Couldn't play" : e.getMessage());
        }
    }

    @PluginMethod
    public void pause(PluginCall call) { send(call, intent(StoryService.ACTION_PAUSE)); }

    @PluginMethod
    public void resume(PluginCall call) { send(call, intent(StoryService.ACTION_RESUME)); }

    @PluginMethod
    public void seek(PluginCall call) {
        send(call, intent(StoryService.ACTION_SEEK).putExtra(StoryService.EXTRA_MS, (long) call.getDouble("ms", 0.0).doubleValue()));
    }

    @PluginMethod
    public void setTimer(PluginCall call) {
        send(call, intent(StoryService.ACTION_TIMER).putExtra(StoryService.EXTRA_MS, (long) call.getDouble("ms", 0.0).doubleValue()));
    }

    @PluginMethod
    public void stop(PluginCall call) { send(call, intent(StoryService.ACTION_STOP)); }

    @PluginMethod
    public void status(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(StoryService.state(StoryService.running)));
        } catch (Exception e) {
            call.reject("No status");
        }
    }

    @PluginMethod
    public void position(PluginCall call) {
        String k = call.getString("posKey", "");
        JSObject o = new JSObject();
        o.put("ms", k == null || k.isEmpty() ? 0 : StoryService.positionOf(getContext(), k));
        call.resolve(o);
    }
}
