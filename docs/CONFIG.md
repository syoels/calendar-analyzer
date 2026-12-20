# Settings reference

The web page writes these to `config.json` (step 3, *Your settings*). You can also edit the file by hand. If you prefer YAML, `config.yaml` works too once PyYAML is installed (`pip install pyyaml`); `config.json` wins if both exist.

Every key is optional. Without any settings the tool still works:
- organizations come from email domains
- meetings with only your own domain count as internal
- everything else falls into the default category

| Key | What it does | Example |
|---|---|---|
| `owner.name` | Your name, kept out of people lists | `"Alex Owner"` |
| `owner.emails` | Your addresses (your calendar's own address is detected automatically) | `["alex@yourco.example"]` |
| `organization.name` | Your organization's name, used for internal meetings | `"YourCo"` |
| `organization.domains` | Email domains that count as internal | `["yourco.example"]` |
| `team_members` | Colleagues by name or email, treated as internal | `["Sam", "sam@other.example"]` |
| `categories` | Ordered rules. The first match wins. Each rule has `name`, plus any of `keywords` (matched in titles and org names), `domains` and `organizations`. An optional `color` sets its colour. | see below |
| `default_category` | Category for external meetings that no rule matches | `"External"` |
| `highlighted` | Organizations to mark in gold, each with an optional label | `[{"name": "Northwind", "label": "key account"}]` |
| `aliases` | Short forms or typos that mean a known org | `{"NW": "Northwind"}` |
| `domain_names` | Display names for email domains | `{"nw-mail.example": "Northwind"}` |
| `focus.categories` / `focus.organizations` | What the *focus* filter in the charts keeps | `["Clients"]` |
| `labels.organization` / `labels.focus` | Wording used in the charts | `"Account"`, `"Clients"` |
| `vis.min_meetings` | Default *min meetings* filter in the timeline | `2` |
| `vis.last_meeting_days` | Default *last met within* filter (0 = any) | `30` |
| `research.categories` | AI only: which categories to research (empty = the most-met orgs) | `["Partners"]` |
| `research.max_orgs` | AI only: how many orgs to research per run | `20` |
| `research.fields` | AI only: what to find out per org | `[{"field": "summary", "description": "What they do"}]` |
| `analysis.context` | AI only: free text about what you want to learn | `"Which relationships are going quiet?"` |
| `analysis.batch_size` | AI only: events per request | `10` |
| `personal_email_domains` | Webmail domains whose senders count as individuals (a sensible list is built in) | |
| `ignored_email_patterns` | Calendar-system addresses to ignore (rooms, groups) | |

Example `categories`:

```json
[
  { "name": "Clients",  "keywords": ["onboarding", "renewal"], "organizations": ["Northwind"] },
  { "name": "Partners", "domains": ["bluepeak.example"] },
  { "name": "Hiring",   "keywords": ["interview", "candidate"], "color": "#f97316" }
]
```

## Prep blocks

A *prep block* is a short solo event (one or two words, no guests, no video link) whose title names an organization you also really met, such as a 15-minute "Northwind" block before a call. These appear dashed and grey in the timeline. They are excluded from meeting counts and from the *last met* filter.

## Editing results by hand

Edit `meetings.csv` in `analysis_outputs/<name>/`, then redraw the charts:

```bash
python analyze.py --rebuild-vis analysis_outputs/<name>
```

Charts served by the app read the live CSV, so a browser refresh also picks up your edits.
