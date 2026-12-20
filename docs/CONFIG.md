# Settings reference

In the app, set these in step 3, *Your settings*. They're saved in the browser on that device. **Export** and **Import** move them between devices as a JSON file. The command line (`node cli.mjs`) reads the same JSON from `config.json` in the project folder, or from `--config FILE`. A starting point is [`config.example.json`](../config.example.json).

Every key is optional. Without any settings:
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
| `categories` | Ordered rules. The first match wins. Each rule has `name`, plus any of `keywords` (matched as whole words in titles and org names), `domains` and `organizations`. An optional `color` sets its colour. | see below |
| `default_category` | Category for external meetings that no rule matches | `"External"` |
| `highlighted` | Organizations to mark in gold, each with an optional label | `[{"name": "Northwind", "label": "key account"}]` |
| `aliases` | Short forms or typos that mean a known org | `{"NW": "Northwind"}` |
| `domain_names` | Display names for email domains | `{"nw-mail.example": "Northwind"}` |
| `focus.categories` / `focus.organizations` | What the dashboard's *focus* filter keeps | `["Clients"]` |
| `labels.organization` / `labels.focus` | Wording used in the dashboard | `"Account"`, `"Clients"` |
| `vis.min_meetings` | Default *min meetings* on the Timeline | `2` |
| `research.categories` | AI only: which categories to research (empty = the most-met orgs) | `["Partners"]` |
| `research.max_orgs` | AI only: how many orgs to research per run | `20` |
| `research.fields` | AI only: what to find out per org | `[{"field": "summary", "description": "What they do"}]` |
| `analysis.context` | AI only: free text about what you want to learn | `"Which relationships are going quiet?"` |
| `analysis.batch_size` | AI only: events per request (fewer requests matter on free tiers) | `20` |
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

The settings form edits names and keywords. Domains, organizations and colours added in the JSON file are kept when you save from the form.

## Prep blocks

A *prep block* is a short solo event (one or two words, no guests, no video link) whose title names an organization you also really met, such as a 15-minute "Northwind" block before a call. These appear dashed and grey on the Timeline. They are excluded from meeting counts.

## AI settings for the command line

The app keeps the AI connection on the device (step 2). The command line reads it from the environment or from a `.env` file in the project folder:

```bash
AI_PROVIDER=anthropic        # anthropic | openai | gemini | openai-compatible
AI_API_KEY=...
AI_MODEL=...
AI_BASE_URL=                 # only for openai-compatible
```
