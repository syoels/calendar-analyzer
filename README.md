# Calendar Analyzer

See who you meet, how often, and how each relationship develops, straight from your Google Calendar. It runs on your own computer, reads your calendar **read-only**, and draws interactive timelines and charts.

It works for any kind of work. You decide what the categories are. AI is optional: connect any provider with your own token, or none at all.

## Run it

You need [Python 3.9+](https://www.python.org/downloads/) and [git](https://git-scm.com/downloads). Nothing else needs to be installed.

```bash
git clone https://github.com/syoels/calendar-analyzer && cd calendar-analyzer
python app.py
```

Use `python3` instead of `python` if that's what your system calls it. Your browser opens at <http://localhost:5050> and the page walks you through everything:

1. **Connect Google Calendar.** Step-by-step instructions to create your own free access key in Google Cloud (about 5 minutes, once), then sign in. Only read-only access is ever requested.
2. **Connect an AI agent (optional).** Pick Anthropic, OpenAI, Google Gemini, or any OpenAI-compatible server (including local models), paste a token, click *Load models*, then *Connect & test*.
3. **Your settings (optional).** Your name and organization, colleagues, categories, highlighted organizations and so on.
4. **Choose a calendar and dates, and click Analyze.** Results open as interactive charts plus CSV files.

Want to look around first? Click **Try it with fictional sample data**. No Google account is needed.

## What you get

| | |
|---|---|
| **Relationship Timeline** | One row per organization; every meeting as a dot (size = length, colour = category). Filter by minimum meetings, recency, focus, search. Click for full history. |
| **Category Timeline** | Meetings per week, stacked by category. |
| **Engagement Span** | First → last meeting per organization, with milestones: first meeting, follow-ups, "more people joined", in person. |
| **Category Breakdown** | Category share, how the mix shifted over time, and key facts. |
| `meetings.csv`, `organizations.csv`, `personas.csv` | The underlying data, ready for a spreadsheet. |
| `notes.md` | A summary of what changed: new, growing and quiet relationships. Written by the AI when one is connected. |

Each chart is a single self-contained HTML file. It works offline and can be sent to someone as is.

### With and without AI

| Without AI (rules only) | Adds when an AI is connected |
|---|---|
| Organization from attendee email domains, your aliases, fuzzy title matching | Better names for unclear meetings |
| People from attendee lists | Each meeting's likely purpose |
| Categories from your keyword rules; internal and solo detection | Categories for meetings your rules don't cover |
| Prep-block detection (short solo blocks named after an organization) | Short research profile per organization (fields you choose) |
| Statistical summary | Written analytical notes |

When AI is connected, event titles, times, attendees and short descriptions are sent to the provider you chose. Nothing is sent anywhere else.

## Connecting AI without the web page

Copy `.env.example` to `.env` and fill it in. You can also tick *Remember on this computer* in the web page, which writes the same file.

```bash
AI_PROVIDER=anthropic        # anthropic | openai | gemini | openai-compatible
AI_API_KEY=...
AI_MODEL=...                 # any model your key can use
AI_BASE_URL=                 # only for openai-compatible, e.g. http://localhost:11434/v1
```

## Command line (optional)

```bash
python analyze.py --sample                                   # demo data
python analyze.py --list-calendars                           # after signing in once via the web page
python analyze.py --calendar primary --from 2026-01 --to 2026-06
python analyze.py --rebuild-vis analysis_outputs/<name>      # redraw charts after editing the CSVs
```

Add `--no-ai` to skip AI even if it's configured.

## Settings

The web page saves settings to `config.json`. Every field is optional; see [`docs/CONFIG.md`](docs/CONFIG.md) and [`config.example.json`](config.example.json).

## Analysing with Claude Code (optional)

[`.claude/skills/calendar-processor/SKILL.md`](.claude/skills/calendar-processor/SKILL.md) lets an agent such as Claude Code act as the AI. It runs the rule-based pipeline, then reviews and enriches the results itself.

## Privacy and security

- **Read-only:** only the `calendar.readonly` scope is requested, and the app refuses tokens with write access.
- **Local:** the server listens on `localhost` only and rejects requests from other websites.
- **Your files stay out of git:** `client_secret*.json`, `gcal_token.json`, `.env`, `config.json` and `analysis_outputs/` are all git-ignored.

## Project layout

```
app.py              web app + setup wizard (the entry point)
analyze.py          command-line runner
lib/                google auth, calendar client, rules, AI connector, CSVs, charts
templates/          chart templates (d3 is vendored in templates/vendor)
static/index.html   the wizard page
samples/            fictional sample calendar + its settings
docs/CONFIG.md      settings reference
tests/              offline tests:  python -m unittest
```

## License

MIT. See [LICENSE](LICENSE). d3 is ISC-licensed; see `templates/vendor/d3.LICENSE`.
