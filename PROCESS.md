# Screenshot Processing Pipeline

## When to run
Every time new calendar screenshots are added to the `Screenshots/` subfolder (or the root folder).

## Pre-flight: Find new screenshots
Compare screenshot filenames against `processed_screenshots.txt`. Any screenshot not in the log is "new."

## Step 1 — Read & Extract
For each new screenshot:
- Read the image
- Extract: timestamp, organization, persona(s), meeting title, estimated purpose, extra details (emails, locations, platform, guest count)
- Normalize the timestamp to `YYYY-MM-DD HH:MM` format

## Step 2 — Dedup Check (CRITICAL)
Before adding any meeting to `meetings.csv`, check for duplicates. A meeting is considered a **duplicate** if ANY of these match against an existing row:
1. **Same date (day) + same organization** (case-insensitive, fuzzy)
2. **Same date (day) + same primary persona** (the first/main attendee)
3. **Same title** (case-insensitive, trimmed) + timestamp within 2 hours of an existing row

If a duplicate is found: **SKIP** the meeting and log it as "already exists."

## Step 3 — Update meetings.csv
For each non-duplicate meeting, append a row with all columns:
```
timestamp, organization, persona, title, estimated_purpose, organization_meetings_count, persona_meetings_count, extra_details, is_highlighted, confidence, is_prep_block
```

Set `is_highlighted` = true if organization matches any entry in `config.yaml` → `highlighted_orgs`.

Update `organization_meetings_count` and `persona_meetings_count` by counting across the full CSV after insertion.

## Step 4 — Update personas.csv
For each persona in new meetings:
- Check if name already exists in `personas.csv` (case-insensitive match)
- If NEW: add row with name, organization, estimated_role, notes (email, context), is_highlighted
- If EXISTS: optionally update notes if new info is available

## Step 5 — Update organizations.csv
For each organization in new meetings:
- Check if org already exists in `organizations.csv` (case-insensitive, fuzzy)
- If NEW: add row with organization, industry, num_people_met, estimated_relation, is_highlighted
- If EXISTS: update num_people_met if new people from that org appeared; update estimated_relation if the relationship evolved

## Step 6 — Identify unknowns
For any new persona where organization = "Unknown":
- **Has full name or email domain**: Web search to identify
- **Has only a first name (common)**: Cross-reference against all existing meetings
- **Has a nickname or non-English name**: Search transliterations

## Step 7 — Update notes.md
Append a dated section to `notes.md` if the new meetings reveal:
- A new relationship progressing (follow-up where there was none before)
- A new category of meeting
- A notable change in meeting cadence or pattern

## Step 8 — Rebuild all visualizations
The HTML files in `vis/` have hardcoded CSV data. After any CSV change, regenerate all vis files.
See SKILL.md Phase 8 for the full visualization specification.

## Processed Screenshots Log
Maintain `processed_screenshots.txt` listing all screenshot filenames that have been fully processed.
