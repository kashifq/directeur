// Directeur: runs a DP1 ride plan on the Edge. See spec/DP1.md; the reference engine is engine/engine.js.
import Toybox.Application;
import Toybox.Application.Storage;
import Toybox.Background;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.WatchUi;

(:background)
class DirecteurApp extends Application.AppBase {
    var view = null;

    function initialize() {
        AppBase.initialize();
    }

    function onStart(state as Dictionary?) as Void {
    }

    function onStop(state as Dictionary?) as Void {
    }

    function getServiceDelegate() as [System.ServiceDelegate] {
        return [new FetchDelegate()];
    }

    // Fetch the plan every 5 minutes (the shortest interval Connect IQ allows) while the field is in use.
    (:typecheck(disableBackgroundCheck))
    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        Background.registerForTemporalEvent(new Time.Duration(5 * 60));
        view = new DirecteurView();
        return [view];
    }

    // The background fetch finished: keep the texts (the field uses the last good copy) and tell the view.
    (:typecheck(disableBackgroundCheck))
    function onBackgroundData(data as Application.PersistableType) as Void {
        if (!(data instanceof Dictionary)) {
            return;
        }
        var d = data as Dictionary;
        if (d["rider"] != null && d["plan"] != null) {
            Storage.setValue("rider", d["rider"]);
            Storage.setValue("plan", d["plan"]);
            Storage.setValue("fetchedAt", Time.now().value());
            Storage.deleteValue("fetchError");
        } else if (d["error"] != null) {
            Storage.setValue("fetchError", d["error"]);
        }
        if (view != null) {
            view.planArrived();
        }
    }

    // Settings changed in Garmin Connect (plan code or server): fetch again at the next event.
    function onSettingsChanged() as Void {
        Storage.deleteValue("fetchedAt");
    }
}
