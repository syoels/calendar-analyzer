"""
Token Manager — loads the Google OAuth token and refreshes it only when it expires.
Uses ONLY the calendar.readonly scope and refuses to run with any write scope.
"""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

from lib.google_auth import check_readonly_scope, save_tokens


class TokenManager:
    def __init__(self, token_file: str):
        self.token_file = token_file
        if not os.path.exists(token_file):
            raise FileNotFoundError(f"Token file not found: {token_file}")
        with open(token_file, encoding="utf-8") as f:
            self.tokens = json.load(f)
        check_readonly_scope(self.tokens.get("scope", ""))

    def get_access_token(self) -> str:
        # Refresh when unknown expiry or less than 2 minutes left
        if int(self.tokens.get("expires_at", 0)) - 120 < time.time():
            self.refresh()
        return self.tokens["access_token"]

    def get_headers(self) -> dict:
        return {"Authorization": f"Bearer {self.get_access_token()}"}

    def refresh(self):
        refresh_token = self.tokens.get("refresh_token")
        if not refresh_token:
            raise ValueError("No refresh_token stored — sign in to Google again.")
        data = urllib.parse.urlencode({
            "client_id": self.tokens["client_id"],
            "client_secret": self.tokens["client_secret"],
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }).encode()
        req = urllib.request.Request(self.tokens["token_uri"], data=data, method="POST")
        req.add_header("Content-Type", "application/x-www-form-urlencoded")
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                new = json.loads(resp.read())
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"Google token refresh failed ({e.code}): {e.read().decode(errors='replace')}")

        scope = new.get("scope", self.tokens.get("scope", ""))
        check_readonly_scope(scope)
        self.tokens["access_token"] = new["access_token"]
        self.tokens["scope"] = scope
        self.tokens["expires_at"] = int(time.time()) + int(new.get("expires_in", 3600))
        save_tokens(self.token_file, self.tokens)
