"""
Analysis Engine — Uses Claude API to classify calendar meetings.
Sends raw event data → gets structured meeting analysis back.
"""

import json
import urllib.request
import urllib.error
import os
import time
from typing import List, Optional


SYSTEM_PROMPT_TEMPLATE = """You are analyzing calendar meetings for a company executive.

Your job: given a raw calendar event (title, attendees, time, description, location),
classify it into a structured format.

Context about the company:
- The calendar owner is the executive whose meetings are being analyzed
- The company may have highlighted organizations (existing relationships from config)
- Common meeting types: external partners, banks, platforms, legal, accounting, industry peers, internal team

Known internal team members (these indicate INTERNAL meetings when they're the only attendees):
- Names containing the company domain email are internal
- Weekly recurring meetings with the same small group are usually internal

Classification guidelines:
- If attendees have corporate email domains, use those to identify the organization (confirmed confidence)
- If title contains "Weekly", "Sync", "1:1" with only internal people → Internal
- If title contains a fund/firm name → categorize by org type (Investor, Banking, Legal, etc.)
- If attendees are from banks (identifiable by domain/title) → Banking
- If attendees are from credit/debt firms → Debt/Credit
- Non-English titles are common — translate and interpret them
- Short abbreviated titles often correspond to known aliases from config — resolve them
- A meeting right after an external meeting with no external guests is likely an internal debrief

For EACH event, return a JSON object with these fields:
{
  "organization": "Company/org name (or 'Internal' for team meetings, 'Personal' for personal)",
  "personas": "Semicolon-separated names of external attendees (exclude the CEO and internal team)",
  "title_clean": "Cleaned/normalized meeting title",
  "estimated_purpose": "One-line description of meeting purpose",
  "category": "Investor|Debt|Banking|Legal|Accounting|Internal|Partnership|Platform|Personal|Networking|Other",
  "confidence": "confirmed|high|medium|low|unknown",
  "extra_details": "Emails, location, notable details",
  "is_internal": true/false,
  "reasoning": "Brief explanation of classification logic"
}

IMPORTANT:
- confidence=confirmed means email domain proves identity
- confidence=high means strong contextual inference
- confidence=medium means reasonable guess
- confidence=low means speculative
- confidence=unknown means truly unidentifiable
"""


class AnalysisEngine:
    def __init__(self, api_key: str, model: str = "claude-sonnet-4-20250514"):
        self.api_key = api_key
        self.model = model
        self.api_url = "https://api.anthropic.com/v1/messages"

    def _call_claude(self, user_prompt: str, max_tokens: int = 4096) -> str:
        """Make a single Claude API call."""
        body = json.dumps({
            "model": self.model,
            "max_tokens": max_tokens,
            "system": SYSTEM_PROMPT_TEMPLATE,
            "messages": [{"role": "user", "content": user_prompt}],
        }).encode()

        req = urllib.request.Request(self.api_url, data=body, method="POST")
        req.add_header("Content-Type", "application/json")
        req.add_header("x-api-key", self.api_key)
        req.add_header("anthropic-version", "2023-06-01")

        try:
            with urllib.request.urlopen(req) as resp:
                result = json.loads(resp.read())
                return result["content"][0]["text"]
        except urllib.error.HTTPError as e:
            error_body = e.read().decode()
            if e.code == 429:
                # Rate limited — wait and retry
                time.sleep(5)
                return self._call_claude(user_prompt, max_tokens)
            raise RuntimeError(f"Claude API error ({e.code}): {error_body}")

    def analyze_batch(self, events: List[dict], calendar_owner_email: str = "",
                      known_team_emails: List[str] = None) -> List[dict]:
        """
        Analyze a batch of events. Sends them in groups of 10 to Claude.

        Returns list of analysis dicts, one per event, in the same order.
        """
        if known_team_emails is None:
            known_team_emails = []

        results = []
        batch_size = 10

        for i in range(0, len(events), batch_size):
            batch = events[i:i + batch_size]
            batch_results = self._analyze_batch_chunk(
                batch, calendar_owner_email, known_team_emails
            )
            results.extend(batch_results)

            # Brief pause between batches to respect rate limits
            if i + batch_size < len(events):
                time.sleep(1)

        return results

    def _analyze_batch_chunk(self, events: List[dict], owner_email: str,
                              team_emails: List[str]) -> List[dict]:
        """Analyze a chunk of up to 10 events in a single Claude call."""
        events_text = ""
        for idx, event in enumerate(events):
            attendee_lines = []
            for a in event.get("attendees", []):
                name = a.get("name", "")
                email = a.get("email", "")
                org_flag = " [organizer]" if a.get("organizer") else ""
                is_self = " [calendar owner]" if a.get("self") else ""
                attendee_lines.append(f"    - {name} <{email}>{org_flag}{is_self}")

            attendees_str = "\n".join(attendee_lines) if attendee_lines else "    (no attendees listed)"

            events_text += f"""
--- EVENT {idx + 1} ---
Title: {event.get('title', '(no title)')}
Start: {event.get('start', '')}
End: {event.get('end', '')}
Location: {event.get('location', '')}
Description: {event.get('description', '')[:300]}
Creator: {event.get('creator_name', '')} <{event.get('creator_email', '')}>
Organizer: {event.get('organizer_name', '')} <{event.get('organizer_email', '')}>
Attendees ({event.get('attendee_count', 0)}):
{attendees_str}
Event ID: {event.get('event_id', '')}
"""

        team_context = ""
        if team_emails:
            team_context = f"\nKnown internal team emails: {', '.join(team_emails)}"
        if owner_email:
            team_context += f"\nCalendar owner email: {owner_email}"

        prompt = f"""Analyze these {len(events)} calendar events and return a JSON array with one object per event, in the same order.
{team_context}

{events_text}

Return ONLY a valid JSON array of {len(events)} objects (no markdown fencing, no explanation before/after). Each object must have: organization, personas, title_clean, estimated_purpose, category, confidence, extra_details, is_internal, reasoning."""

        response_text = self._call_claude(prompt, max_tokens=8192)

        # Parse JSON from response
        try:
            # Strip markdown fencing if present
            text = response_text.strip()
            if text.startswith("```"):
                text = text.split("\n", 1)[1]
                if text.endswith("```"):
                    text = text[:-3]
                text = text.strip()
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return parsed
            return [parsed]
        except json.JSONDecodeError:
            # If parsing fails, return empty analyses
            return [{"organization": "Unknown", "personas": "", "title_clean": e.get("title", ""),
                      "estimated_purpose": "Analysis failed", "category": "Other",
                      "confidence": "unknown", "extra_details": "", "is_internal": False,
                      "reasoning": "JSON parse failed"} for e in events]

    def research_org(self, org_name: str, research_fields: list = None) -> dict:
        """Research an organization using Claude's knowledge.

        Args:
            org_name: Name of the organization to research
            research_fields: List of dicts with 'field' and 'description' keys
                           (from config.yaml → intelligence.research_fields)
        """
        if research_fields is None:
            research_fields = [
                {"field": "size", "description": "Organization size (AUM, revenue, headcount, etc.)"},
                {"field": "focus_areas", "description": "Primary areas of focus"},
                {"field": "relevance", "description": "Relevance to the user's industry (true/false)"},
                {"field": "relevant_examples", "description": "Notable examples of work in relevant area"},
                {"field": "typical_engagement", "description": "Typical engagement size/scope"},
                {"field": "stage_focus", "description": "What stage/maturity they engage with"},
                {"field": "notable_info", "description": "One sentence of key info"},
            ]

        fields_json = "\n".join(
            f'  "{f["field"]}": "{f["description"]}"'
            for f in research_fields
        )

        prompt = f"""Research this organization and return a JSON object:

Organization: {org_name}

Return ONLY a valid JSON object with these fields:
{{
  "name": "exact name",
{fields_json}
}}

Be factual. Use 'unknown' if you don't have data."""

        response_text = self._call_claude(prompt, max_tokens=1024)

        try:
            text = response_text.strip()
            if text.startswith("```"):
                text = text.split("\n", 1)[1]
                if text.endswith("```"):
                    text = text[:-3]
                text = text.strip()
            return json.loads(text)
        except json.JSONDecodeError:
            result = {"name": org_name}
            for f in research_fields:
                result[f["field"]] = "unknown"
            result["notable_info"] = "Research failed"
            return result

    def generate_notes(self, meetings: List[dict], orgs: List[dict]) -> str:
        """Generate analytical notes about the meeting patterns."""
        # Summarize the data
        org_summary = []
        for org in orgs[:30]:
            org_summary.append(f"- {org.get('organization', '?')}: {org.get('num_people_met', '?')} people, {org.get('industry', '?')}, {org.get('estimated_relation', '?')}")

        meeting_count = len(meetings)
        categories = {}
        for m in meetings:
            cat = m.get("category", "Other")
            categories[cat] = categories.get(cat, 0) + 1

        cat_summary = ", ".join(f"{k}: {v}" for k, v in sorted(categories.items(), key=lambda x: -x[1]))

        prompt = f"""Based on this calendar analysis data, write analytical notes about what's happening.
Write in markdown format with sections for key themes.

Data summary:
- {meeting_count} total meetings analyzed
- Categories: {cat_summary}
- Top organizations:
{chr(10).join(org_summary)}

Write 3-5 sections analyzing patterns: fundraising signals, relationship building,
financial health indicators, strategic direction, and any red/green flags.
Keep it concise and analytical — this is intelligence analysis, not a report."""

        return self._call_claude(prompt, max_tokens=4096)
