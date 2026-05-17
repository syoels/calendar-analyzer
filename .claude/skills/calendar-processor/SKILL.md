# Calendar Meeting Processor

Process calendar data (from screenshots or API pull) into structured CSV files and interactive visualizations.

**Before running**: Load `config.yaml` from the project root. All user-specific values (company name, team members, highlighted orgs, aliases, intelligence config) come from this file.

**First-time setup**: If `config.yaml` doesn't exist, ask the user:
1. "What's your name and company?"
2. "Who are your team members?"
3. "What type of Organization Intelligence do you want per meeting?"
   - Examples: "Investor Intelligence" (for fundraising), "Prospect Research" (for sales), "Partner Analysis" (for BD)
4. "What fields should I research for each new org?" (e.g., AUM & check size for investors, revenue & headcount for prospects)
5. "Are there organizations you want highlighted?" (e.g., existing investors, current clients)
Then generate `config.yaml` from their answers.

## Inputs
- A directory containing Google Calendar screenshot images (PNG) or raw calendar data (`gcal_events.csv`/`gcal_events.json`)
- `config.yaml` — user-specific configuration (company, team, highlighted orgs, aliases, intelligence settings)
- Optionally: existing CSV files to append to (for incremental processing)

## Outputs
All outputs go to the same root directory:
- `meetings.csv` — one row per meeting
- `personas.csv` — one row per unique person
- `organizations.csv` — one row per unique organization
- `notes.md` — analytical notes on patterns
- `processed_screenshots.txt` — log of processed filenames
- `vis/` — interactive HTML visualizations

## Full Pipeline

### Phase 0: Discover New Screenshots
```
1. List all *.png files in the Screenshots/ subdirectory (or root directory)
2. If processed_screenshots.txt exists, load it
3. New screenshots = all PNGs NOT in the processed log
4. If no new screenshots, STOP and report "nothing new to process"
5. Report: "Found N new screenshots to process"
```

### Phase 1: Extract Meeting Data from Screenshots
```
For each new screenshot (use Read tool to view the image):
  Extract these fields:
  - timestamp: YYYY-MM-DD HH:MM format
  - organization: the external company/fund (use config.company_name for internal, "Personal" for personal)
  - persona: semicolon-separated list of attendees (exclude config.calendar_owner)
  - title: meeting title exactly as shown
  - estimated_purpose: one-line description of what this meeting is likely about
  - extra_details: emails, locations, platforms (Zoom/Meet/Teams), guest counts, notes

  Tips for extraction:
  - Meeting time is in the calendar event header (e.g., "Monday, March 23 · 4:00 – 4:30pm")
  - Organization is inferred from email domains (e.g., @examplefund.com → Example Fund)
  - Attendees are listed under "guests" with their emails
  - Look for: Google Meet links, Zoom links, Teams links, physical addresses
  - Non-English text is common for local banking/accounting meetings — translate/transliterate
  - Short calendar blocks are often abbreviations — interpret contextually using config.known_aliases

  Use parallel agents (batches of 10-20 screenshots each) for large sets.
```

### Phase 1.5: Fuzzy Name / Org Matching

**CRITICAL — run this BEFORE dedup, on every newly extracted meeting.**

Calendar entries often use abbreviations, misspellings, or shorthand for organization
and person names. These must be resolved to canonical names before further processing.

**Step 1: Known alias lookup**
Check the extracted org/title against the alias table in `config.yaml` → `known_aliases`.
If matched, replace with the canonical name.

```
Example aliases (defined in config.yaml):
  "Short" → "Full Organization Name"
  "Abbrev" → "Full Fund Name"
  etc.
```

**Step 2: Fuzzy match against existing organizations**
For any org name that did NOT match the alias table AND is not already a known org:
1. Compute similarity (Levenshtein / subsequence ratio) against ALL existing org names
   in organizations.csv
2. If similarity > 0.7 with any existing org → flag as PROBABLE MATCH
3. Also check if the extracted name is a substring of an existing org name, or vice versa
4. If a probable match is found → use the existing canonical org name
5. Log the resolution: "FUZZY MATCHED: '<input>' → '<canonical>' (similarity: 0.83)"

**Step 3: Fuzzy match for person names**
Same approach for persona names:
1. Check against existing personas in personas.csv
2. Normalize: strip titles (Mr/Mrs/Dr), handle transliteration variants,
   handle first-name-only matches when org context matches
3. If "John" appears in a meeting with FundX context → match to existing
   "John Smith" from FundX

**Step 4: Short-title event classification**
Calendar events with very short titles (1-2 words) and no attendees/description
are often personal reminders that abbreviate an org name. For these:
1. Check if the title fuzzy-matches any known org (alias table + organizations.csv)
2. If matched → classify as a meeting with that org AND flag as a **prep block** (see Phase 2.5)
3. If NOT matched → classify as "Unknown" with confidence "low"

**IMPORTANT: Every single meeting — whether from screenshots, JSON, or manual entry —
MUST pass through Phase 1.5 before proceeding. Never skip fuzzy matching.**

### Phase 2: Dedup Check
```python
# A meeting is a DUPLICATE if ANY of these match an existing row:
# 1. Same date (YYYY-MM-DD) + same organization (case-insensitive)
#    EXCEPTION: config.company_name and "Personal" orgs are excluded from this check
#    (multiple internal/personal meetings on the same day are normal)
# 2. Same date + same meeting title (case-insensitive, trimmed)
#
# If duplicate: SKIP and log as "DUPLICATE: [reason]"
# If new: add to the append list
```

### Phase 2.5: Prep Block Detection

**CRITICAL — run on every meeting, every time. This determines `is_prep_block` column.**

A meeting is a **prep block** if ALL of the following are true:
1. No attendees (persona field is empty)
2. Short title (1-2 words) that is just the org name or a known alias/abbreviation
3. No video call link (no zoom.us, meet.google, teams.microsoft in description/location)
4. The org has at least one OTHER meeting that is NOT a prep block
5. Org is not "Unknown", config.company_name, or "Personal"

How title matching works (Step 2):
- Title exactly matches org name (case-insensitive)
- Title is a known alias from config.yaml known_aliases
- Title is a substring of org name
- Title has >0.7 string similarity to org name
- Title matches the first word of the org name

Prep block implications:
- `is_prep_block` = TRUE in meetings.csv
- Displayed on vis1 timeline in muted gray (#475569) with dashed border, 60% opacity
- **NOT counted** toward "min # meetings" filter
- **NOT considered** for "last meeting time" filter (only real meetings determine last-meeting date)
- Still appears on the org's timeline row for context

Examples of prep blocks:
- "FundName" (no attendees, short, matches org alias) → prep block
- "BankAbbrev" (no attendees, short, substring of full bank name) → prep block

Examples that are NOT prep blocks:
- "Company × OtherCo - Intro meeting" (descriptive title, 6 words) → real meeting
- "Call: Company <> Fund" (has attendees) → real meeting
- "Person@Company" (contains @, more like a scheduled call) → real meeting

### Phase 3: Update meetings.csv
```
Columns: timestamp,organization,persona,title,estimated_purpose,organization_meetings_count,persona_meetings_count,extra_details,is_highlighted,confidence,is_prep_block

For is_prep_block, apply the rules from Phase 2.5 above.

For is_highlighted, check organization against config.yaml → highlighted_orgs list
(case-insensitive, partial match).

If creating from scratch: write header + all rows sorted by timestamp
If appending: append new rows to existing file

After writing, recount organization_meetings_count and persona_meetings_count across full file.
```

### Phase 4: Update personas.csv
```
Columns: name,organization,estimated_role,notes,is_highlighted

For each persona in new meetings:
  1. Check if name already exists (case-insensitive fuzzy match)
  2. Skip internal team members listed in config.yaml → team_members IF they already exist
  3. If NEW: add with estimated_role based on email domain, meeting context, title patterns
  4. If EXISTS but has new info (e.g., new email): update notes field
```

### Phase 5: Update organizations.csv
```
Columns: organization,category,num_people_met,estimated_relation,is_highlighted

For each org in new meetings:
  1. Check if org already exists (case-insensitive, fuzzy match including abbreviations from config)
  2. If NEW: add with category estimate and relation to company
  3. If EXISTS: update num_people_met and estimated_relation if relationship evolved
     (e.g., "1 meeting" → "3 meetings, escalating to in-person")
```

### Phase 6: Identify Unknowns & Estimate Confidence

Every row in all 3 CSVs gets a `confidence` column with one of:
- `confirmed` — verified via email domain, web search, or explicit calendar details
- `high` — strong contextual inference (e.g., known abbreviation, clear email domain)
- `medium` — reasonable guess based on domain knowledge
- `low` — speculative
- `unknown` — truly unidentifiable, just a first name with no context

**Step 1: Context-based estimation (BEFORE web search)**
For any unidentified name/org, use domain knowledge to make educated guesses:
- Consider the company's industry context (from config) for likely meeting types
- Names should be considered in the relevant tech/industry context
- Calendar abbreviations are common — check config.known_aliases
- Meeting time/duration/sequence gives context: a 30-min block right after an external meeting is likely a debrief
- Who was met BEFORE and AFTER a mystery meeting? Adjacent meetings give context

**Step 2: Web search (for medium+ confidence candidates)**
```
IF has full name (first + last) OR email with company domain:
  → Web search: "{name}" + relevant industry keywords
  → Confidence: confirmed if found, medium if partial match

IF has only a nickname or uncommon name:
  → Search transliterations if applicable
  → Check relevant industry community
  → Confidence: medium if good match found

IF has only a common first name with no email:
  → Cross-reference against existing meetings
  → If no match: confidence = unknown

IF name looks like a company/project:
  → Search as company name, then as person
  → Confidence: low unless strong match
```

**Step 3: Add confidence to CSVs**
- meetings.csv: `confidence` column reflects how sure we are about the org/persona identification
- personas.csv: `confidence` column reflects how sure we are about who this person is
- organizations.csv: `confidence` column reflects how sure we are about the org identification

### Phase 7: Update notes.md
```
Append a dated section if new meetings reveal:
  - New relationship progression (follow-up where there was none before)
  - New category of meeting (e.g., first in-person meeting with a new org type)
  - Notable cadence change
  - Any signals worth noting for the user's goals

Format:
  ## Update: YYYY-MM-DD
  - [bullet points of what changed]
```

### Phase 7.5: Organization Intelligence

**This phase is driven entirely by `config.yaml → intelligence`.**

```
For any NEW organization whose category matches config.intelligence.trigger_categories:
1. Web search using the org name + relevant keywords
2. Populate each field defined in config.intelligence.research_fields
3. Add/update entry in org_research.csv (columns = research_fields from config)
4. Update the orgResearch object in vis/1-escalation-timeline/index.html
   so the info panel shows intelligence data on hover

Skip research for orgs whose category matches config.intelligence.skip_categories.
Also skip orgs already present in org_research.csv.
```

The intelligence feature is fully configurable. Examples:
- **Fundraising CEO**: trigger on "investor"/"fund" categories → research AUM, check size, portfolio, stage
- **Sales lead**: trigger on "prospect"/"enterprise" → research revenue, headcount, tech stack, budget cycle
- **BD manager**: trigger on "partner"/"platform" → research market share, integration capabilities, partnership history
- **Recruiter**: trigger on "company" → research culture, growth rate, eng team size, tech stack

### Phase 8: Rebuild Visualizations

**CRITICAL DATA PATTERN — applies to ALL visualizations, current and future:**
Every visualization HTML MUST use this dual-source pattern:
1. Primary: `fetch('../../meetings.csv')` — live CSV is the source of truth
2. Fallback: `const FALLBACK_CSV = \`...\`` — full CSV baked into the HTML
3. Loader: `async function loadCSV()` tries fetch first, returns FALLBACK_CSV on failure
4. Entry: `loadCSV().then(csv => renderChart(csv))` wraps all rendering

**When CSVs are updated (new meetings added, columns changed, etc.), you MUST:**
- Update the FALLBACK_CSV string in EVERY visualization HTML
- This ensures the HTML files work standalone when sent to others
- Use parallel agents to update all vis files simultaneously

```
Use parallel agents — one per visualization:

1. vis/1-escalation-timeline/index.html
   Relationship Escalation Timeline
   - One row per multi-meeting org (filtered by config.primary_filter.organizations)
   - Dots sized by duration, colored by team involvement
   - Gold border for highlighted orgs (from config.highlighted_orgs)
   - Floating draggable info panel with meeting details + org intelligence (from orgResearch object)
   - Red dashed "TODAY" vertical line
   - Right panel width: 420px
   - D3.js, dark theme

2. vis/2-category-timeline/index.html
   Meeting Category Stacked Area Chart
   - Weekly counts by category (from config.category_rules)
   - Key event annotations
   - D3.js, dark theme

3. vis/3-deal-timeline/index.html
   Deal Timeline / Gantt Chart
   - Horizontal bar per org (2+ meetings), first→last meeting
   - Color by category (from config.deal_categories)
   - Milestone markers: intro (small), follow-up (medium), team escalation (large), in-person (star)
   - Gold border for highlighted orgs
   - Red dashed TODAY line
   - Floating draggable info panel

4. vis/4-category-breakdown/index.html
   Category Breakdown
   - LEFT: Donut chart of meeting count by deal category
   - RIGHT: Stacked area timeline showing how category mix evolved week by week
   - BOTTOM: Auto-generated key insights strip
```

### Phase 9: Update Processed Log
```
Append all newly processed screenshot filenames to processed_screenshots.txt
```

### Phase 10: Rename Screenshots (Optional)
```
Format: YYYY-MM-DD_HHMM_org-name.png
Where:
  - Date/time is the MEETING time (not screenshot capture time)
  - org-name is lowercase kebab-case
  - If screenshot maps to multiple meetings, use the first/primary one

Maintain a rename_map.csv: original_filename,new_filename,meeting_timestamp,organization
```

## Dedup Edge Cases
- Multiple internal (config.company_name) meetings on the same day: ALLOW (common)
- Multiple personal meetings on the same day: ALLOW
- Same org meeting twice on same day: CHECK meeting times — if >2hrs apart, allow both
- Abbreviated titles matching: use config.known_aliases for resolution
- Normalize spelling before dedup using fuzzy matching from Phase 1.5
