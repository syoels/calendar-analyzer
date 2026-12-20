"""Helpers for the Python tests (the local server and browser tests)."""
import os
import sys
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

os.environ.setdefault("CA_QUIET", "1")
import app  # noqa: E402


def serve():
    """Start app.py's server on a free port. Returns (server, base_url)."""
    server = app.make_server(0)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/"
