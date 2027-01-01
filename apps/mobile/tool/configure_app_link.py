"""Keep the generated App Link filter in sync without modifying other filters."""
from pathlib import Path
import re
import sys
from xml.dom import Node, minidom

MARKER = "adda-app-link"
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def configure(path, host):
    if host:
        labels = host.split(".")
        if (len(host) > 253 or len(labels) < 2 or
                not all(LABEL.fullmatch(label) for label in labels) or
                not re.search("[a-z]", labels[-1]) or
                re.fullmatch("0x[0-9a-f]+", labels[-1])):
            raise ValueError("ADDA_APP_LINK_HOST must be a bare DNS hostname")

    raw = path.read_bytes()
    if not host and MARKER.encode() not in raw:
        return
    doc = minidom.parseString(raw)
    activities = [a for a in doc.getElementsByTagName("activity")
                  if a.getAttribute("android:name") in (
                      ".MainActivity", "dev.orbit.friends.orbit.MainActivity")]
    if len(activities) != 1:
        raise ValueError("Expected one MainActivity")
    activity = activities[0]
    markers = [n for n in activity.childNodes
               if n.nodeType == Node.COMMENT_NODE and n.data.strip() == MARKER]
    if len(markers) != raw.count(MARKER.encode()) or len(markers) > 1:
        raise ValueError("Unexpected App Link markers")
    if markers:
        marker = markers[0]
        old = marker.nextSibling
        while old and old.nodeType == Node.TEXT_NODE and not old.data.strip():
            old = old.nextSibling
        if not old or old.nodeType != Node.ELEMENT_NODE or old.tagName != "intent-filter":
            raise ValueError("Invalid generated App Link block")
        data = old.getElementsByTagName("data")
        if (len(data) != 1 or old.getAttribute("android:autoVerify") != "true" or
                data[0].getAttribute("android:scheme") != "https" or
                "/auth/callback" not in (data[0].getAttribute("android:path"),
                                          data[0].getAttribute("android:pathPrefix"))):
            raise ValueError("Refusing to replace unrelated intent filter")
        while marker.nextSibling is not old:
            activity.removeChild(marker.nextSibling)
        activity.removeChild(old)
        activity.removeChild(marker)

    if host:
        activity.appendChild(doc.createComment(MARKER))
        rule = doc.createElement("intent-filter")
        rule.setAttribute("android:autoVerify", "true")
        for tag, name in (("action", "android.intent.action.VIEW"),
                          ("category", "android.intent.category.DEFAULT"),
                          ("category", "android.intent.category.BROWSABLE")):
            child = doc.createElement(tag)
            child.setAttribute("android:name", name)
            rule.appendChild(child)
        data = doc.createElement("data")
        data.setAttribute("android:scheme", "https")
        data.setAttribute("android:host", host)
        data.setAttribute("android:path", "/auth/callback")
        rule.appendChild(data)
        activity.appendChild(rule)
    new = doc.toxml(encoding="utf-8")
    if new != raw:
        path.write_bytes(new)


if __name__ == "__main__":
    configure(Path(sys.argv[1]), sys.argv[2])
