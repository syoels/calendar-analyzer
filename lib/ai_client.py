"""
AI connector — one small interface over several providers.

Nothing in this project talks to an AI model unless you connect one with a token.
Connect by setting environment variables (or a .env file), or from the web UI:

    AI_PROVIDER   anthropic | openai | openai-compatible | gemini
    AI_API_KEY    the provider's API key / token (optional for local servers)
    AI_MODEL      the model name to use (required; see the provider's docs)
    AI_BASE_URL   optional; required for openai-compatible (e.g. http://localhost:11434/v1)

Only the Python standard library is used.
"""

import json
import os
import time
import urllib.error
import urllib.request

PROVIDERS = ("anthropic", "openai", "openai-compatible", "gemini")

DEFAULT_BASE_URLS = {
    "anthropic": "https://api.anthropic.com",
    "openai": "https://api.openai.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
}

PROVIDER_ALIASES = {
    "claude": "anthropic",
    "google": "gemini",
    "openai_compatible": "openai-compatible",
    "compatible": "openai-compatible",
    "local": "openai-compatible",
    "ollama": "openai-compatible",
}


class AIError(RuntimeError):
    pass


class AIClient:
    def __init__(self, provider: str, model: str, api_key: str = "", base_url: str = "",
                 timeout: int = 120, max_retries: int = 5):
        provider = (provider or "").strip().lower()
        provider = PROVIDER_ALIASES.get(provider, provider)
        if provider not in PROVIDERS:
            raise AIError(f"Unknown AI provider '{provider}'. Use one of: {', '.join(PROVIDERS)}")
        if not model:
            raise AIError("AI_MODEL is required (the model name for your provider).")
        if provider != "openai-compatible" and not api_key:
            raise AIError(f"An API key is required for provider '{provider}'.")
        if provider == "openai-compatible" and not base_url:
            raise AIError("AI_BASE_URL is required for an openai-compatible provider.")

        self.provider = provider
        self.model = model
        self.api_key = api_key or ""
        self.base_url = (base_url or DEFAULT_BASE_URLS.get(provider, "")).rstrip("/")
        self.timeout = timeout
        self.max_retries = max_retries

    # ─── Construction helpers ────────────────────────────────────
    @classmethod
    def from_env(cls):
        """Return a client from AI_* environment variables, or None if not configured."""
        provider = os.environ.get("AI_PROVIDER", "").strip()
        if not provider:
            return None
        return cls(
            provider=provider,
            model=os.environ.get("AI_MODEL", "").strip(),
            api_key=os.environ.get("AI_API_KEY", "").strip(),
            base_url=os.environ.get("AI_BASE_URL", "").strip(),
        )

    def describe(self) -> dict:
        """Safe-to-display summary (never includes the key)."""
        return {"provider": self.provider, "model": self.model, "base_url": self.base_url}

    # ─── Public API ──────────────────────────────────────────────
    def complete(self, system: str, user: str, max_tokens: int = 4096) -> str:
        """Send one system + user prompt, return the model's text reply."""
        url, headers, body = getattr(self, f"_req_{self.provider.replace('-', '_')}")(system, user, max_tokens)
        data = self._post(url, headers, body)
        return getattr(self, f"_parse_{self.provider.replace('-', '_')}")(data)

    def ping(self) -> str:
        """Tiny request used to verify a connection."""
        return self.complete("Reply with the single word: ok", "ping", max_tokens=16)

    # ─── Model listing (used by the setup wizard) ────────────────
    @staticmethod
    def list_models(provider: str, api_key: str = "", base_url: str = "") -> list:
        provider = PROVIDER_ALIASES.get((provider or "").lower(), (provider or "").lower())
        base = (base_url or DEFAULT_BASE_URLS.get(provider, "")).rstrip("/")
        if not base:
            raise AIError("A base URL is needed to list models for this provider.")
        headers = {}
        if provider == "anthropic":
            url, headers = f"{base}/v1/models?limit=100", {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
        elif provider == "gemini":
            url, headers = f"{base}/models?pageSize=200", {"x-goog-api-key": api_key}
        else:
            url = f"{base}/models"
            if api_key:
                headers = {"Authorization": f"Bearer {api_key}"}
        req = urllib.request.Request(url)
        for k, v in headers.items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read())
        except urllib.error.HTTPError as e:
            raise AIError(f"{provider} rejected the request ({e.code}): {e.read().decode(errors='replace')[:300]}")
        except urllib.error.URLError as e:
            raise AIError(f"Could not reach {url}: {e.reason}")
        if provider == "gemini":
            return sorted(m["name"].split("/", 1)[-1] for m in data.get("models", [])
                          if "generateContent" in m.get("supportedGenerationMethods", []))
        return sorted(m.get("id", "") for m in data.get("data", []) if m.get("id"))

    # ─── Provider request builders ───────────────────────────────
    def _req_anthropic(self, system, user, max_tokens):
        return (
            f"{self.base_url}/v1/messages",
            {"x-api-key": self.api_key, "anthropic-version": "2023-06-01"},
            {"model": self.model, "max_tokens": max_tokens, "system": system,
             "messages": [{"role": "user", "content": user}]},
        )

    def _req_openai(self, system, user, max_tokens):
        headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
        return (
            f"{self.base_url}/chat/completions",
            headers,
            {"model": self.model, "max_tokens": max_tokens,
             "messages": [{"role": "system", "content": system},
                          {"role": "user", "content": user}]},
        )

    _req_openai_compatible = _req_openai

    def _req_gemini(self, system, user, max_tokens):
        return (
            f"{self.base_url}/models/{self.model}:generateContent",
            {"x-goog-api-key": self.api_key},
            {"systemInstruction": {"parts": [{"text": system}]},
             "contents": [{"role": "user", "parts": [{"text": user}]}],
             "generationConfig": {"maxOutputTokens": max_tokens}},
        )

    # ─── Provider response parsers ───────────────────────────────
    @staticmethod
    def _parse_anthropic(data):
        return "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")

    @staticmethod
    def _parse_openai(data):
        choices = data.get("choices") or []
        if not choices:
            raise AIError(f"Empty response: {json.dumps(data)[:300]}")
        return choices[0].get("message", {}).get("content") or ""

    _parse_openai_compatible = _parse_openai

    @staticmethod
    def _parse_gemini(data):
        cands = data.get("candidates") or []
        if not cands:
            raise AIError(f"Empty response: {json.dumps(data)[:300]}")
        parts = cands[0].get("content", {}).get("parts", [])
        return "".join(p.get("text", "") for p in parts)

    # ─── HTTP ────────────────────────────────────────────────────
    def _post(self, url, headers, body):
        payload = json.dumps(body).encode()
        delay = 2.0
        for attempt in range(self.max_retries + 1):
            req = urllib.request.Request(url, data=payload, method="POST")
            req.add_header("Content-Type", "application/json")
            for k, v in headers.items():
                req.add_header(k, v)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    return json.loads(resp.read())
            except urllib.error.HTTPError as e:
                detail = e.read().decode(errors="replace")[:500]
                if e.code in (429, 500, 502, 503, 504, 529) and attempt < self.max_retries:
                    time.sleep(delay)
                    delay = min(delay * 2, 60)
                    continue
                raise AIError(f"{self.provider} API error ({e.code}): {detail}")
            except urllib.error.URLError as e:
                if attempt < self.max_retries:
                    time.sleep(delay)
                    delay = min(delay * 2, 60)
                    continue
                raise AIError(f"Could not reach {self.provider} at {url}: {e.reason}")
        raise AIError("Retries exhausted")


def parse_json_reply(text: str):
    """Extract JSON from a model reply, tolerating ``` fences and surrounding prose."""
    t = (text or "").strip()
    if t.startswith("```"):
        t = t.split("\n", 1)[1] if "\n" in t else ""
        if t.rstrip().endswith("```"):
            t = t.rstrip()[:-3]
    t = t.strip()
    try:
        return json.loads(t)
    except json.JSONDecodeError:
        pass
    for open_c, close_c in (("[", "]"), ("{", "}")):
        s, e = t.find(open_c), t.rfind(close_c)
        if s != -1 and e > s:
            try:
                return json.loads(t[s:e + 1])
            except json.JSONDecodeError:
                continue
    raise ValueError("No JSON found in model reply")
