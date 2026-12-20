"""
Google OAuth (read-only Calendar) — shared by the web app and gcal_auth.py.

Only the calendar.readonly scope is ever requested. Uses PKCE.
"""

import base64
import hashlib
import json
import os
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request

SCOPES = ["https://www.googleapis.com/auth/calendar.readonly"]


def find_client_secret(project_root: str):
    for f in sorted(os.listdir(project_root)):
        if f.startswith("client_secret") and f.endswith(".json"):
            return os.path.join(project_root, f)
    return None


def load_client(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    client = data.get("installed") or data.get("web")
    if not client or "client_id" not in client:
        raise ValueError("This doesn't look like a Google OAuth client JSON file.")
    return client


def validate_client_json(text: str) -> dict:
    data = json.loads(text)
    client = data.get("installed") or data.get("web")
    if not client or "client_id" not in client or "client_secret" not in client:
        raise ValueError("Not a Google OAuth client file (expected an 'installed' or 'web' section).")
    return data


def new_pkce():
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def build_auth_url(client: dict, redirect_uri: str, challenge: str, state: str) -> str:
    params = {
        "client_id": client["client_id"],
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(SCOPES),
        "access_type": "offline",
        "prompt": "consent",
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": state,
    }
    auth_uri = client.get("auth_uri", "https://accounts.google.com/o/oauth2/auth")
    return f"{auth_uri}?{urllib.parse.urlencode(params)}"


def exchange_code(client: dict, code: str, redirect_uri: str, verifier: str) -> dict:
    token_uri = client.get("token_uri", "https://oauth2.googleapis.com/token")
    data = urllib.parse.urlencode({
        "code": code,
        "client_id": client["client_id"],
        "client_secret": client["client_secret"],
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
        "code_verifier": verifier,
    }).encode()
    req = urllib.request.Request(token_uri, data=data, method="POST")
    req.add_header("Content-Type", "application/x-www-form-urlencoded")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            tokens = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Token exchange failed ({e.code}): {e.read().decode(errors='replace')}")

    scope = tokens.get("scope", "")
    check_readonly_scope(scope)
    return {
        "access_token": tokens["access_token"],
        "refresh_token": tokens.get("refresh_token"),
        "token_uri": token_uri,
        "client_id": client["client_id"],
        "client_secret": client["client_secret"],
        "scope": scope,
        "expires_at": int(time.time()) + int(tokens.get("expires_in", 3600)),
    }


def check_readonly_scope(scope: str):
    if "calendar.readonly" not in scope:
        raise PermissionError(f"Granted scope '{scope}' does not include calendar.readonly")
    rest = scope.replace("https://www.googleapis.com/auth/calendar.readonly", "")
    for harmless in ("openid", "profile", "email"):
        rest = rest.replace(harmless, "")
    if "calendar" in rest:
        raise PermissionError(f"A calendar write scope was granted ({scope}); refusing to use it.")


def save_tokens(path: str, tokens: dict):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(tokens, f, indent=2)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
