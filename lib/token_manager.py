"""
Token Manager — Google OAuth2 token loading and refresh.
Uses ONLY calendar.readonly scope. Refuses to proceed if write scope detected.
"""

import json
import os
import urllib.request
import urllib.parse
import urllib.error
import time


class TokenManager:
    def __init__(self, token_file: str, credentials_file: str = None):
        self.token_file = token_file
        self.credentials_file = credentials_file
        self.tokens = None
        self._load()

    def _load(self):
        """Load tokens from disk."""
        if not os.path.exists(self.token_file):
            raise FileNotFoundError(f"Token file not found: {self.token_file}")
        with open(self.token_file) as f:
            self.tokens = json.load(f)
        self._verify_scope()

    def _verify_scope(self):
        """Abort if any write scope is present."""
        scope = self.tokens.get("scope", "")
        if "calendar.readonly" not in scope:
            raise PermissionError(f"Token scope '{scope}' is not calendar.readonly")
        # Check no write scope snuck in
        stripped = scope.replace("https://www.googleapis.com/auth/calendar.readonly", "")
        stripped = stripped.replace("openid", "").replace("profile", "").replace("email", "").strip()
        if "calendar" in stripped:
            raise PermissionError(f"Write calendar scope detected in: {scope}")

    def _save(self):
        """Save tokens to disk."""
        with open(self.token_file, "w") as f:
            json.dump(self.tokens, f, indent=2)

    def get_access_token(self) -> str:
        """Return a valid access token, refreshing if needed."""
        self.refresh_if_needed()
        return self.tokens["access_token"]

    def refresh_if_needed(self):
        """Refresh the access token if it's expired or close to expiry."""
        # Always try refresh if we don't know expiry
        # In practice, tokens from Google last 1 hour
        self._do_refresh()

    def _do_refresh(self):
        """Perform token refresh using refresh_token."""
        refresh_token = self.tokens.get("refresh_token")
        if not refresh_token:
            raise ValueError("No refresh_token in token file")

        data = urllib.parse.urlencode({
            "client_id": self.tokens["client_id"],
            "client_secret": self.tokens["client_secret"],
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }).encode()

        req = urllib.request.Request(self.tokens["token_uri"], data=data, method="POST")
        req.add_header("Content-Type", "application/x-www-form-urlencoded")

        try:
            with urllib.request.urlopen(req) as resp:
                new_tokens = json.loads(resp.read())
        except urllib.error.HTTPError as e:
            error_body = e.read().decode()
            raise RuntimeError(f"Token refresh failed ({e.code}): {error_body}")

        # Verify scope
        granted_scope = new_tokens.get("scope", self.tokens.get("scope", ""))
        if "calendar.readonly" not in granted_scope:
            raise PermissionError(f"Refreshed token scope '{granted_scope}' missing calendar.readonly")

        self.tokens["access_token"] = new_tokens["access_token"]
        if "expires_in" in new_tokens:
            self.tokens["expires_in"] = new_tokens["expires_in"]
            self.tokens["refreshed_at"] = int(time.time())
        self.tokens["scope"] = granted_scope

        self._save()

    def get_headers(self) -> dict:
        """Return Authorization header dict."""
        return {"Authorization": f"Bearer {self.get_access_token()}"}
