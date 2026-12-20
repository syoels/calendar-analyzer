"""Generate a fictional sample calendar. All names and domains are invented (.example is reserved)."""
import json, random
from datetime import datetime, timedelta, timezone
random.seed(7)
OWNER = {"email": "alex@yourco.example", "name": "Alex Owner", "self": True}
TEAM = [{"email": "sam@yourco.example", "name": "Sam Teammate"}, {"email": "riley@yourco.example", "name": "Riley Teammate"}]
ORGS = {
  "northwind.example": ["Dana Fox", "Lee Park", "Mira Stone"],
  "bluepeak.example": ["Omar Vale", "Ines Cole"],
  "harborlight.example": ["Tess Moreno"],
  "quillworks.example": ["Ravi Shah", "June Bell"],
  "copperleaf.example": ["Nico Grant"],
  "silverline-labs.example": ["Ada Quinn", "Bo Hart"],
  "maple-and-co.example": ["Cal Reed"],
}
TOPICS = ["Intro call", "Follow-up", "Working session", "Review", "Planning", "Catch up", "Demo"]
start = datetime(2026, 7, 6, tzinfo=timezone(timedelta(hours=2)))
events, n = [], 0
def ev(day, hour, mins, title, atts, loc="", video=True, desc=""):
    global n; n += 1
    s = start + timedelta(days=day, hours=hour)
    e = s + timedelta(minutes=mins)
    a = [dict(OWNER, response="accepted", organizer=False)] + [dict(x, response="accepted", organizer=False, self=False) for x in atts]
    events.append({"event_id": f"evt{n:04d}", "title": title, "start": s.isoformat(), "end": e.isoformat(),
        "location": loc, "description": desc, "creator_email": OWNER["email"], "creator_name": OWNER["name"],
        "organizer_email": OWNER["email"], "organizer_name": OWNER["name"], "attendees": a if atts else [],
        "attendee_count": len(a) if atts else 0, "status": "confirmed",
        "hangout_link": "https://meet.google.com/abc-defg-hij" if video and atts else "", "html_link": "", "recurring_event_id": ""})
# weekly internal sync
for w in range(24):
    ev(w*7, 10, 45, "Weekly sync", TEAM)
# relationships with varying cadence
plan = {"northwind.example": (3, 10), "bluepeak.example": (10, 6), "harborlight.example": (40, 3),
        "quillworks.example": (5, 14), "copperleaf.example": (20, 2), "silverline-labs.example": (60, 5), "maple-and-co.example": (100, 2)}
for dom, (first, count) in plan.items():
    people = [{"email": p.split()[0].lower() + "@" + dom, "name": p} for p in ORGS[dom]]
    org = dom.split(".")[0].replace("-", " ").title()
    day = first
    for i in range(count):
        who = people[: min(len(people), 1 + i // 2)]
        extra = TEAM[:1] if i >= 3 else []
        inperson = i == count - 1 and count >= 5
        title = f"{org} / YourCo - {TOPICS[min(i, len(TOPICS)-1)]}"
        if i > 0 and random.random() < 0.4:
            ev(day, 8, 15, org.split()[0], [], video=False)  # prep block
        ev(day, 14 + (i % 3), random.choice([30, 45, 60]), title, who + extra,
           loc="Their office" if inperson else "", video=not inperson)
        day += max(3, int(random.gauss(14 - i, 4)))
# personal-address guest and solo blocks
ev(25, 18, 60, "Coffee with Pat", [{"email": "pat.lane@personal-mail.example", "name": "Pat Lane"}], loc="Cafe", video=False)
for d in range(0, 160, 9):
    ev(d, 7, 30, "Focus time", [], video=False)
ev(30, 12, 30, "Dentist", [], video=False)
events.sort(key=lambda e: e["start"])
json.dump({"calendar_name": "Sample calendar (fictional)", "events": events}, open(__import__("os").path.join(__import__("os").path.dirname(__import__("os").path.abspath(__file__)), "sample_events.json"), "w"), indent=1)
print(len(events))
