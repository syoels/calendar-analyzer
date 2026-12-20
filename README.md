# Calendar Analyzer

**Your calendar already knows which relationships are growing and which are going quiet. This shows you.**

Connect Google Calendar and get one interactive dashboard: who you meet, how often, how each relationship develops, and where your time goes. It runs entirely in your browser, on your phone or computer. There's no server, no sign-up, and Google access is read-only.

![The timeline of a made-up founder's half year: a big client fades out, a pilot becomes the main account, one investor says yes and another passes, hiring starts, a referral turns into a new client](docs/demo.gif)

<sub>One row per organization, one dot per meeting. The demo calendar is invented: Jordan, who runs a small analytics studio, with made-up clients, investors and people.</sub>

## Why you'd use it

- **Read the story on a timeline.** Every relationship on one line: when it started, when it sped up, when it went quiet, and the meetings that mattered.
- **See your accounts at a glance.** Most-met organizations, new ones, and the ones that went quiet. Spans show first meeting to last, with follow-ups, more people joining and in-person visits.
- **Know where the week goes.** Clients, partners, vendors, internal: categories you define, per week or as shares.
- **Open any organization.** Its people, every meeting, and, with AI, what it does and what each meeting was likely about.
- **Get the story in words.** With AI, notes on what's growing, what's slipping and what needs a follow-up. Without an AI key, **✨ Ask my AI app** sends a summary to Claude, Gemini or ChatGPT, with no names or meeting titles in it.
- **Combine calendars** from several Google accounts. A meeting that's in more than one calendar counts once. You can add calendars to an analysis later.
- **Keep it or share it.** Save the dashboard as one file that opens offline anywhere, or download the data for a spreadsheet.

## Setup

Takes about 10 minutes, once. After that it's one tap.

**1. Open the app.**
- Easiest: **https://syoels.github.io/calendar-analyzer/**. On a phone, *Add to Home Screen* makes it behave like an app.
- Or run your own copy (needs [Python 3.10+](https://www.python.org/downloads/)):
  ```bash
  git clone https://github.com/syoels/calendar-analyzer && cd calendar-analyzer
  python app.py      # opens http://localhost:5050
  ```

Want to look around first? Tap **Try it with fictional sample data**. You don't need Google for that.

**2. Create a Google Client ID.** This is a free key that lets the app ask Google for read-only access. The app shows these steps too, with the exact values to copy.
1. [Create a Google Cloud project](https://console.cloud.google.com/projectcreate), with any name.
2. [Enable the Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) for it.
3. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview). Choose **External**, then fill in an app name and your email. Under **Audience → Test users**, add every Google account you'll sign in with.
4. Go to [Clients](https://console.cloud.google.com/auth/clients) → **Create client** → **Web application**, and add:

   | | On the hosted app | On your own copy |
   |---|---|---|
   | Authorized JavaScript origin | `https://syoels.github.io` | `http://localhost:5050` |
   | Authorized redirect URI | `https://syoels.github.io/calendar-analyzer/` | `http://localhost:5050/` |

5. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`), paste it into step 1 of the app and tap **Save**. No client secret is needed.

**3. Sign in with Google** and allow read-only access. To add a second account (work and personal, say), tap **+ Add another Google account** under the calendar list.

**4. Connect an AI (optional).** Pick Gemini (free tier), Anthropic, OpenAI or any OpenAI-compatible service. Tap **Get a key**, copy it, come back and tap **Paste key**; the app picks a model and tests it. You can also skip this step: everything works without AI.

**5. Add your settings (optional).** Your name and email, your company's domain, your categories (e.g. *Clients*, *Partners*), and organizations to highlight. *Export* and *Import* move them between devices. All the options are in [docs/CONFIG.md](docs/CONFIG.md).

**6. Pick calendars and months, then tap Analyze.** The dashboard opens when it's done. Analyses are saved on this device: open them from the start page, or add calendars to one later from its **⋮** menu.

To set it up for others, add them as test users and send them `https://syoels.github.io/calendar-analyzer/?gcid=<your-client-id>`. The link fills in the Client ID, and each person signs in with their own account. Opening sign-in to everyone needs Google's verification; [docs/GOOGLE-VERIFICATION.md](docs/GOOGLE-VERIFICATION.md) has the checklist.

## Privacy

- **Nothing goes through a server of ours.** The only network calls are to Google, and to the AI provider you chose, if any.
- **Read-only.** Only the `calendar.readonly` scope is requested; the app refuses any token with write access.
- **Stays on your device.** Your results, settings and (only if you tick *Remember*) your AI key stay in this browser, and you can delete them in the app. Saved dashboard files make no network requests at all.
- **With AI,** event titles, times, attendees and short descriptions go straight from your device to your provider. Gemini's free tier may use what it receives to improve Google's products, so for private calendars use a paid key, another provider, or no AI.

Full policy: [privacy](web/privacy.html) · [terms](web/terms.html).

## For developers

- **Command line:** the same engine runs in [Node.js 20+](https://nodejs.org/): `node cli.mjs --sample`, `node cli.mjs --events work.json --events home.json`, `node cli.mjs --rebuild <folder>`. AI comes from `AI_PROVIDER`, `AI_API_KEY` and `AI_MODEL` (see `.env.example`).
- **Your own GitHub Pages copy:** fork the repo, then go to *Settings → Pages → Source → GitHub Actions*. Add the Pages address to your Client ID's origins and redirect URIs.
- **Tests:** `npm test` runs everything offline in seconds, and CI runs it on Linux, Windows and macOS. Run the tests before and after every change, and add tests in the same change. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and, for AI coding agents, [CLAUDE.md](CLAUDE.md).

MIT licensed ([LICENSE](LICENSE)). d3 is ISC-licensed (`web/vendor/d3.LICENSE`).
