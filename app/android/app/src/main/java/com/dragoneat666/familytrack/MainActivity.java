package com.dragoneat666.familytrack;

import android.os.Bundle;

import com.dragoneat666.familytrack.contacts.ContactsPlugin;
import com.dragoneat666.familytrack.cook.CookPlugin;
import com.dragoneat666.familytrack.notify.NotifyPlugin;
import com.dragoneat666.familytrack.read.ReadPlugin;
import com.dragoneat666.familytrack.share.SharePlugin;
import com.dragoneat666.familytrack.sleep.SleepPlugin;
import com.dragoneat666.familytrack.sleep.StoryPlugin;
import com.dragoneat666.familytrack.wallpaper.WallpaperPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Reminders and pins: our own notification code (see notify/).
        registerPlugin(NotifyPlugin.class);
        // "From my phone's contacts" in the contact editor (see contacts/).
        registerPlugin(ContactsPlugin.class);
        // Cooking mode: screen on, "Yes chef" voice, timers (see cook/).
        registerPlugin(CookPlugin.class);
        // "Share → Family Track" from other apps: import a recipe (see share/).
        registerPlugin(SharePlugin.class);
        // Recipes from screenshots, or from the screen as a video plays (see read/).
        registerPlugin(ReadPlugin.class);
        // A finished picture puzzle as the phone's background (see wallpaper/).
        registerPlugin(WallpaperPlugin.class);
        // Sleep sounds that keep playing with the tablet locked (see sleep/).
        registerPlugin(SleepPlugin.class);
        // Bedtime stories, the same way.
        registerPlugin(StoryPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
