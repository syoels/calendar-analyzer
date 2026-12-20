# Calendar Analyzer

See who you meet, how often, and how each relationship develops, straight from your Google Calendar. One interactive dashboard holds timelines, engagement spans, category mix and organization details.

It runs **entirely in your browser, on any device**: phone, tablet or computer. Your calendar, your AI key and your results stay on that device; there is no server of ours. Calendar access is **read-only**.

It works for any kind of work. You decide what the categories are. AI is optional: connect Anthropic, OpenAI, Google Gemini or any OpenAI-compatible service with your own key, or use none.

## Use it

**On a phone or any device:** open **https://syoels.github.io/calendar-analyzer/**. Nothing to install. On a phone, *Add to Home Screen* makes it behave like an app.

**On your computer**, if you'd rather run your own copy (needs [Python 3.10+](https://www.python.org/downloads/)):

```bash
git clone https://github.com/syoels/calendar-analyzer && cd calendar-analyzer
python app.py
```

Either way, the page walks you through everything:

1. **Connect Google Calendar.** Step-by-step instructions to create a free Google *Client ID* (about 5 minutes, once). The page shows the exact values to paste. Then sign in.
2. **Connect an AI (optional).** Pick a provider, tap **Get a key** (it opens the provider's key page), copy the key, come back and tap **Paste key**. The app picks a model and tests the connection. Google Gemini has a free tier; see the privacy note below.
3. **Your settings (optional).** Who you are, your colleagues, your categories, organizations to highlight. *Export* and *Import* move them between devices.
4. **Choose one or more calendars and the dates, then tap Analyze.** Calendars you pick are analysed together. A meeting that appears in several of them counts once. The dashboard opens when it's done. Calendars from another Google account can join too: tap **+ Add another Google account** below the list.

Want to look around first? Tap **Try it with fictional sample data**. No Google account is needed.

## The dashboard

One dashboard, with filters that apply to every view: period, categories, calendars (when you analysed several), focus, internal meetings, search.

| View | Shows |
|---|---|
| **Overview** | Category mix, most-met organizations, new / growing / gone-quiet relationships |
| **Timeline** | One row per organization; every meeting as a dot (size = length, colour = category, dashed = prep block) |
| **Engagement** | First → last meeting per organization, with milestones: first meeting, follow-ups, more people joining, in person |
| **Categories** | Meetings per week by category, as counts or shares |
| **Organizations / People** | Sortable lists |
| **Notes** | A summary of what changed; written by the AI when one is connected |

Tap any organization for its details: research (with AI), people, and every meeting. The **⋮** menu has **Save snapshot**, which gives you the whole dashboard as one HTML file. It opens offline on any device and can be sent to someone as is. Your analyses live only in this browser, so a snapshot is also your backup. **Download data (.zip)** holds every table and note (`meetings.csv`, `organizations.csv`, `personas.csv`, `notes.md`, …), for spreadsheets or the command line. **Add calendars** adds more calendars, from any of your accounts, to the same analysis and period. Only the new meetings go to the AI; earlier answers are kept.

### With and without AI

| Without AI (rules only) | Adds when an AI is connected |
|---|---|
| Organization from attendee email domains, your aliases, fuzzy title matching | Better names for unclear meetings |
| People from attendee lists | Each meeting's likely purpose |
| Categories from your keyword rules; internal and solo detection | Categories for meetings your rules don't cover |
| Prep-block detection (short solo blocks named after an organization) | Short research profile per organization (fields you choose) |
| Statistical summary | Written analytical notes |

With AI connected, event titles, times, attendees and short descriptions go **directly from your device to the provider you chose**. Your key is kept only for the browser tab, unless you tick *Remember on this device*.

**Gemini's free tier:** Google may use what's sent to improve its products, human reviewers may read it, and Google asks users not to send personal information on the free tier. For private calendars, turn on billing for the key in Google AI Studio, use another provider, or skip AI. The app shows this note next to the Gemini option.

**No key at all: "Ask my AI app".** In the dashboard, **✨ Ask my AI app** prepares a question with a summary of your meetings and shares it to the AI app you already use, such as Claude, Gemini or ChatGPT, on your own subscription. It shares organization names, categories, meeting counts and dates, but no people's names, email addresses or meeting titles. The answer appears in that app.

## Sharing a setup

Someone who already created a Google Client ID can add others as *test users* in Google Cloud and share a link that fills it in: `https://syoels.github.io/calendar-analyzer/?gcid=<client-id>`. Each person still signs in with their own Google account, and nothing is shared between them. While the Client ID is in testing, every Google account used with it must be a test user, including your own second account.

## Command line (optional)

The same engine runs in [Node.js 20+](https://nodejs.org/) for scripts and the Claude skill:

```bash
node cli.mjs --sample                                # fictional demo → analysis_outputs/…/dashboard.html
node cli.mjs --events raw_events.json                # events exported from the app's files
node cli.mjs --events work.json --events home.json   # several calendars together
node cli.mjs --rebuild analysis_outputs/<name>       # after editing meetings.csv by hand
```

AI for the CLI comes from `AI_PROVIDER`, `AI_API_KEY` and `AI_MODEL` (see `.env.example`). Settings come from `config.json` (see [docs/CONFIG.md](docs/CONFIG.md)).

## Opening it to everyone

If the app uses one built-in Google Client ID, Google limits sign-in to up to 100 test users until it verifies the app. [docs/GOOGLE-VERIFICATION.md](docs/GOOGLE-VERIFICATION.md) is a step-by-step checklist; the [privacy policy](web/privacy.html) and [terms](web/terms.html) it needs are part of the site.

## Hosting your own copy

The `web/` folder is a static site, so any static host works. This repo deploys it to GitHub Pages: after pushing, go to *Settings → Pages → Source* and choose **GitHub Actions**. Add your Pages address to your Google Client ID's authorized origins and redirect URIs.

## Privacy and security

- **Read-only Google access.** Only the `calendar.readonly` scope is requested, and the app refuses any token with write access. The sign-in token lasts about an hour and is kept only for the tab.
- **Nothing leaves your device** except calls to Google and to the AI provider you chose.
- **Stored on the device only:** results in the browser's IndexedDB, settings in local storage. You can delete them in the app.
- **Safe against hostile calendar data:** event text is treated as data, both in AI prompts and in the dashboard.

## Project layout

```
web/                 the app (static site): index.html, app.js, dashboard.js/.css
web/engine/          the analysis engine (ES modules; runs in browsers and Node)
web/samples/         fictional sample calendar + its settings
app.py               tiny local server for web/
cli.mjs              command line (Node)
tests/js/            engine, dashboard and CLI tests (node --test)
tests/py/            local server + end-to-end browser tests (python -m unittest)
docs/                CONFIG.md (settings), DEVELOPMENT.md (how to develop and test),
                     GOOGLE-VERIFICATION.md (opening Google sign-in to everyone)
```

## Contributing

Run the tests before and after every change, and add or update tests in the same change. `npm test` runs everything, or `node --test` and `python -m unittest` separately. The suite runs offline in seconds, and CI runs it on Linux, Windows and macOS. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md); [CLAUDE.md](CLAUDE.md) has the short version for AI coding agents.

## License

MIT. See [LICENSE](LICENSE). d3 is ISC-licensed; see `web/vendor/d3.LICENSE`.
