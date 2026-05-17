# Calendar Intelligence Analyzer

A tool that pulls Google Calendar data, extracts meeting patterns, and generates interactive D3.js visualizations — designed for professionals tracking external relationships over time.

## What It Does

1. **Pulls** events from Google Calendar (read-only API access)
2. **Extracts** structured data: who you met, which organization, meeting purpose, frequency
3. **Detects** patterns: prep blocks, repeat meetings, escalation signals
4. **Visualizes** relationships as interactive timelines, funnels, and charts

## Quick Start

### Prerequisites

- Python 3.8+
- A Google account with Calendar data
- An Anthropic API key (for AI-powered analysis)

### Step 1: Google Cloud Project Setup

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project (any name, e.g., "calendar-analyzer")
3. Enable the **Google Calendar API**:
   - Navigate to APIs & Services → Library
   - Search "Google Calendar API" → Enable
4. Create OAuth credentials:
   - Navigate to APIs & Services → Credentials
   - Click "Create Credentials" → "OAuth client ID"
   - Application type: **Desktop app**
   - Name: anything (e.g., "Calendar Analyzer")
   - Download the JSON file
5. Place the downloaded JSON file in this project root directory
   - It should be named `client_secret_<id>.apps.googleusercontent.com.json`
   - The auth script auto-discovers any file matching `client_secret*.json`

6. Configure OAuth Consent Screen:
   - Navigate to APIs & Services → OAuth consent screen
   - User type: **External** (or Internal if using Google Workspace)
   - Add your own email as a test user
   - Scopes: add `https://www.googleapis.com/auth/calendar.readonly`

### Step 2: Authenticate

```bash
python3 gcal_auth.py
```

This opens a browser window where you approve read-only calendar access. After approval, tokens are saved to `gcal_token.json`. This file is auto-generated — never commit it.

### Step 3: Set Anthropic API Key

```bash
export ANTHROPIC_API_KEY="sk-ant-your-key-here"
```

Required for AI-powered meeting analysis (purpose estimation, role detection, org identification).

### Step 4: Pull Calendar Data

```bash
python3 gcal_pull.py              # Interactive: lists calendars, asks which one
python3 gcal_pull.py 1            # Pull calendar #1
python3 gcal_pull.py 1 2025-01 2026-04  # Pull specific date range
```

Outputs: `gcal_events.csv` and `gcal_events.json`

### Step 5: Run Analysis

Use the Claude-powered pipeline (via Cowork or Claude Code) with the skill at `.claude/skills/calendar-processor/SKILL.md`. This processes the raw calendar data into:

- `meetings.csv` — structured meeting records
- `personas.csv` — unique people encountered
- `organizations.csv` — unique organizations
- `org_research.csv` — organization intelligence data
- `notes.md` — analytical observations
- `vis/` — interactive HTML visualizations

### Step 6: View Visualizations

Open any HTML file in `vis/` directly in a browser:

- `vis/1-escalation-timeline/index.html` — Relationship Escalation Timeline
- `vis/2-category-timeline/index.html` — Meeting Category Stacked Area
- `vis/3-deal-timeline/index.html` — Deal Timeline / Gantt Chart
- `vis/4-category-breakdown/index.html` — Category Breakdown

### Step 7: Run Web UI (Optional)

```bash
python3 app.py
# Open http://localhost:5050
```

## Configuration

Copy `config.example.yaml` to `config.yaml` and fill in your details:

```bash
cp config.example.yaml config.yaml
```

The config file tells the analysis pipeline:
- Your name (to exclude from attendee lists)
- Your company name (to identify internal meetings)
- Your team members (to exclude from external persona tracking)
- Your highlighted organizations (for gold-border treatment in visualizations)
- Known aliases/abbreviations (for fuzzy org name matching)
- Which orgs belong to your primary focus category (for the filter in vis/1)

See `config.example.yaml` for the full schema with comments.

## File Structure

```
├── README.md                 ← You are here
├── config.example.yaml       ← Config template (commit this)
├── config.yaml               ← Your config (DO NOT commit)
├── .gitignore                ← Excludes sensitive/generated files
├── gcal_auth.py              ← OAuth setup script
├── gcal_pull.py              ← Calendar data puller
├── app.py                    ← Optional web UI server
├── lib/                      ← Python library modules
│   ├── token_manager.py
│   ├── calendar_client.py
│   ├── analysis_engine.py
│   ├── csv_builder.py
│   └── vis_generator.py
├── static/                   ← Web UI static assets
├── .claude/skills/           ← Claude analysis pipeline instructions
│   └── calendar-processor/SKILL.md
├── vis/                      ← Generated visualizations (gitignored)
├── templates/                ← Vis HTML templates (gitignored)
└── [generated data files]    ← CSVs, JSON, screenshots (all gitignored)
```

## Security Notes

- **Read-only access**: Only the `calendar.readonly` scope is requested. This tool cannot create, modify, or delete calendar events.
- **Local only**: All data stays on your machine. No data is sent anywhere except Google's API (to fetch events) and Anthropic's API (for analysis).
- **Credentials**: `gcal_token.json` and `client_secret*.json` contain sensitive OAuth tokens. Never commit them.

## License

MIT
