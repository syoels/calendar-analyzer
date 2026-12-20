# Getting the Google sign-in verified

This only matters if the app uses **one built-in Google Client ID for everyone**. Until Google verifies the app:
- it stays in *testing* mode
- only people added as **test users** (up to 100) can sign in
- everyone sees an "unverified app" warning

People who use their own Client ID don't need any of this.

Calendar read access (`calendar.readonly`) is a **sensitive** scope, so Google reviews two things:
- **Branding:** who you are, the homepage, the privacy policy and the domain.
- **The scope:** why the app needs calendar access, shown in a demo video.

The scope review usually takes a few business days; allow a few weeks in total.

## 1. Use your own domain (recommended)

Google requires you to prove you own the app's domain in Google Search Console. It also recommends that apps on shared hosting use their own domain, and people report that `github.io` addresses fail domain checks. So:

1. Buy a domain from any registrar, about $10–15 a year (e.g. `calendaranalyzer.app`, or a subdomain of a domain you already own).
2. In the repo: *Settings → Pages → Custom domain*. Enter the domain and follow GitHub's DNS instructions. Tick **Enforce HTTPS** once it's available.
3. In Google Search Console (`https://search.google.com/search-console`), add the domain and verify it with the DNS record it gives you. Use the same Google account that owns the Cloud project.
4. In your OAuth client (*Google Auth Platform → Clients*), add the new address as an **Authorized JavaScript origin** (`https://your-domain`) and **Authorized redirect URI** (`https://your-domain/`). Keep the `github.io` ones until people have moved over.

## 2. Branding (Google Auth Platform → Branding)

| Field | Value |
|---|---|
| App name | `Calendar Analyzer`. It must not include "Google" or imitate a Google product. |
| User support email | your email (this stays in Google Cloud, not in the repo) |
| App logo | `web/icons/icon-512.png` resized to 120×120 (optional; adding a logo triggers review) |
| Application home page | `https://your-domain/` |
| Privacy policy | `https://your-domain/privacy.html` |
| Terms of service | `https://your-domain/terms.html` |
| Authorized domains | `your-domain` |
| Developer contact | your email |

The home page already describes what the app does, links to the privacy policy, and shows a privacy note next to the sign-in button. All three are Google requirements, and `tests/py/test_server.py` checks them.

## 3. Data access (Google Auth Platform → Data access)

Add exactly one scope: `.../auth/calendar.readonly`. When asked how it's used, a justification you can adapt:

> Calendar Analyzer shows users an analysis of their own meetings: which organizations and people they meet, how often, and how each relationship develops over time. After the user picks one or more of their calendars and a date range, the app reads those events (titles, times, attendees, locations) with calendar.readonly and builds the charts entirely in the user's browser. No server receives the data. The app never writes to the calendar, so read-only access is the narrowest scope that provides the feature. Without it, the app has no function.

## 4. Demo video (YouTube, visibility *Unlisted*)

Record a screen capture, 2–4 minutes, in English or with English captions, showing:

1. The home page at `https://your-domain/`, with the privacy policy link visible.
2. Tapping **Sign in with Google**. The **address bar must show the Client ID** on Google's consent screen, so Google can match it to your project.
3. The consent screen listing calendar read access, then tapping **Allow**.
4. Back in the app: picking calendars and a date range, tapping **Analyze**.
5. The dashboard using the data: the timeline, an organization's meetings, the categories.
6. *Disconnect / sign out*, and where users can revoke access (`myaccount.google.com/permissions`).

## 5. Publish and submit

1. *Google Auth Platform → Audience → Publish app* (switches it from Testing to In production).
2. *Verification Center → Prepare for verification*. Fill in the scope justification and the YouTube link, then submit.
3. Watch your support email: Google often asks follow-up questions, and the review pauses until you answer.

While it's under review, test users can keep using the app.
