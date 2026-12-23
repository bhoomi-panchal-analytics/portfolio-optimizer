"""python -m app.cli token <email> [--days 90]   Creates the user if needed and prints a token once. Needs an owner connection."""
import argparse, hashlib, os, secrets
import psycopg

p = argparse.ArgumentParser(); p.add_argument("cmd", choices=["token"]); p.add_argument("email"); p.add_argument("--days", type=int, default=90); a = p.parse_args()
t = "qe_" + secrets.token_urlsafe(32)
with psycopg.connect(os.environ["QE_OWNER_DSN"]) as c:
    u = c.execute("SELECT id FROM pf.app_user WHERE lower(email) = lower(%s)", (a.email,)).fetchone() or c.execute("INSERT INTO pf.app_user (email) VALUES (%s) RETURNING id", (a.email,)).fetchone()
    c.execute("INSERT INTO pf.api_token (token_hash, user_id, expires_at) VALUES (%s, %s, now() + %s * interval '1 day')", (hashlib.sha256(t.encode()).digest(), u[0], a.days))
print(t)
