#!/usr/bin/env python3
"""
Google Calendar Read-Only OAuth Setup
======================================
This script performs the OAuth2 flow to get a READ-ONLY access token
for Google Calendar. No write permissions are requested.

HOW IT WORKS:
1. Opens a browser for you to log in to Google
2. You approve READ-ONLY calendar access on the consent screen
3. Google redirects to localhost with an auth code
4. Script exchanges the code for tokens and saves them to gcal_token.json

SCOPE REQUESTED (read this carefully):
  https://www.googleapis.com/auth/calendar.readonly

This is the ONLY scope. It allows reading calendar events.
It does NOT allow creating, modifying, or deleting anything.

USAGE:
  python3 gcal_auth.py
"""

import json
import http.server
import urllib.parse
import urllib.request
import webbrowser
import os
import sys
import hashlib
import base64
import secrets

# ─── Configuration ───────────────────────────────────────────────
# THE ONLY SCOPE - READ ONLY. NO WRITE PERMISSIONS.
SCOPES = ["https://www.googleapis.com/auth/calendar.readonly"]

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
CREDENTIALS_FILE = None
TOKEN_FILE = os.path.join(SCRIPT_DIR, "gcal_token.json")
REDIRECT_PORT = 8090
REDIRECT_URI = f"http://localhost:{REDIRECT_PORT}"

# ─── Find credentials JSON ──────────────────────────────────────
def find_credentials():
    for f in os.listdir(SCRIPT_DIR):
        if f.startswith("client_secret") and f.endswith(".json"):
            return os.path.join(SCRIPT_DIR, f)
    return None

# ─── PKCE (Proof Key for Code Exchange) ─────────────────────────
def generate_pkce():
    """Generate PKCE code verifier and challenge for security."""
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()
    ).rstrip(b"=").decode()
    return verifier, challenge

# ─── Local HTTP server to catch the redirect ─────────────────────
class OAuthHandler(http.server.BaseHTTPRequestHandler):
    auth_code = None

    def do_GET(self):
        query = urllib.parse.urlparse(self.path).query
        params = urllib.parse.parse_qs(query)

        if "code" in params:
            OAuthHandler.auth_code = params["code"][0]
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"""
                <html><body style="font-family:sans-serif; text-align:center; padding:60px;">
                <h2 style="color:green;">Authorization successful!</h2>
                <p>Read-only calendar access granted. You can close this tab.</p>
                </body></html>
            """)
        elif "error" in params:
            self.send_response(400)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            error = params.get("error", ["unknown"])[0]
            self.wfile.write(f"""
                <html><body style="font-family:sans-serif; text-align:center; padding:60px;">
                <h2 style="color:red;">Authorization failed</h2>
                <p>Error: {error}</p>
                </body></html>
            """.encode())
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format, *args):
        pass  # Suppress server logs


def main():
    # Find credentials
    creds_path = find_credentials()
    if not creds_path:
        print("ERROR: No client_secret*.json file found in", SCRIPT_DIR)
        sys.exit(1)

    with open(creds_path) as f:
        creds = json.load(f)["installed"]

    client_id = creds["client_id"]
    client_secret = creds["client_secret"]
    auth_uri = creds["auth_uri"]
    token_uri = creds["token_uri"]

    # Print what we're requesting
    print("=" * 60)
    print("Google Calendar - READ-ONLY OAuth Setup")
    print("=" * 60)
    print()
    print("Scope requested:")
    for s in SCOPES:
        print(f"  {s}")
    print()
    print("This grants READ-ONLY access. No write permissions.")
    print()

    # Generate PKCE
    code_verifier, code_challenge = generate_pkce()

    # Build authorization URL
    params = {
        "client_id": client_id,
        "redirect_uri": REDIRECT_URI,
        "response_type": "code",
        "scope": " ".join(SCOPES),
        "access_type": "offline",      # Get a refresh token
        "prompt": "consent",            # Always show consent screen
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    auth_url = f"{auth_uri}?{urllib.parse.urlencode(params)}"

    # Start local server
    server = http.server.HTTPServer(("localhost", REDIRECT_PORT), OAuthHandler)
    server.timeout = 120  # 2 minute timeout

    print(f"Opening browser for authorization...")
    print(f"(If it doesn't open, go to this URL manually:)")
    print()
    print(auth_url)
    print()

    webbrowser.open(auth_url)

    # Wait for the redirect
    print("Waiting for authorization...")
    while OAuthHandler.auth_code is None:
        server.handle_request()

    auth_code = OAuthHandler.auth_code
    server.server_close()

    print("Got authorization code. Exchanging for tokens...")

    # Exchange auth code for tokens
    token_data = urllib.parse.urlencode({
        "code": auth_code,
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": REDIRECT_URI,
        "grant_type": "authorization_code",
        "code_verifier": code_verifier,
    }).encode()

    req = urllib.request.Request(token_uri, data=token_data, method="POST")
    req.add_header("Content-Type", "application/x-www-form-urlencoded")

    try:
        with urllib.request.urlopen(req) as resp:
            tokens = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        print(f"ERROR: Token exchange failed: {e.code}")
        print(e.read().decode())
        sys.exit(1)

    # Verify the scope we got back
    granted_scope = tokens.get("scope", "")
    print(f"\nGranted scope: {granted_scope}")

    if "calendar.readonly" not in granted_scope:
        print("WARNING: calendar.readonly not in granted scope!")
        sys.exit(1)

    # Check no write scope was granted
    if "calendar " in granted_scope.replace("calendar.readonly", ""):
        print("WARNING: Write scope detected! Aborting.")
        sys.exit(1)

    # Save tokens
    token_output = {
        "access_token": tokens["access_token"],
        "refresh_token": tokens.get("refresh_token"),
        "token_uri": token_uri,
        "client_id": client_id,
        "client_secret": client_secret,
        "scope": granted_scope,
        "expires_in": tokens.get("expires_in"),
    }

    with open(TOKEN_FILE, "w") as f:
        json.dump(token_output, f, indent=2)

    print(f"\nToken saved to: {TOKEN_FILE}")
    print("Scope: READ-ONLY calendar access")
    print("\nDone! You can now use gcal_pull.py to fetch calendar events.")


if __name__ == "__main__":
    main()
