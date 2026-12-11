// Background service: fetch rider.txt then current.txt from <baseUrl>/p/<planCode>/ and hand both to the app.
import Toybox.Application;
import Toybox.Application.Properties;
import Toybox.Background;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;

(:background)
class FetchDelegate extends System.ServiceDelegate {
    var rider = null;

    function initialize() {
        ServiceDelegate.initialize();
    }

    function onTemporalEvent() as Void {
        fetch("rider.txt", method(:onRider));
    }

    function fetch(file as String, cb as Method) as Void {
        var base = Properties.getValue("baseUrl") as String;
        var code = Properties.getValue("planCode") as String;
        Communications.makeWebRequest(
            base + "/p/" + code + "/" + file,
            { "t" => Time.now().value() },   // past the Pages CDN cache
            {
                :method => Communications.HTTP_REQUEST_METHOD_GET,
                :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_TEXT_PLAIN
            },
            cb
        );
    }

    function onRider(status as Number, data as Dictionary or String or Null) as Void {
        if (status == 200 && data instanceof String) {
            rider = data;
            fetch("current.txt", method(:onPlan));
        } else {
            Background.exit({ "error" => "rider.txt: " + status });
        }
    }

    function onPlan(status as Number, data as Dictionary or String or Null) as Void {
        if (status == 200 && data instanceof String) {
            Background.exit({ "rider" => rider, "plan" => data });
        } else {
            Background.exit({ "error" => "current.txt: " + status });
        }
    }
}
