"""Polls RSS feeds, stores new headlines once, and links each to the instruments and sectors it names."""
import argparse, calendar, html, re, time
from datetime import datetime, timedelta, timezone
import feedparser, httpx, psycopg
from psycopg.rows import dict_row
from .db import WORKER_DSN

TAG = re.compile(r"<[^>]+>")
clean = lambda s, n: html.unescape(TAG.sub(" ", s or "")).strip()[:n]


IST = timezone(timedelta(hours=5, minutes=30))


def published(e):
    """RBI and SEBI leave out a standard time zone; their clocks are Indian time."""
    if t := e.get("published_parsed") or e.get("updated_parsed"):
        return datetime.fromtimestamp(calendar.timegm(t), timezone.utc)
    s = re.sub(r"\s*\+0530$", "", (e.get("published") or e.get("updated") or "").strip())
    for f in ("%a, %d %b %Y %H:%M:%S", "%d %b, %Y"):
        try:
            return datetime.strptime(s, f).replace(tzinfo=IST)
        except ValueError:
            pass


def link(text, aliases):
    """Whole words only, so 'gail' does not match 'against'."""
    t = text.lower()
    return [a for a in aliases if re.search(r"(?<![a-z0-9])" + re.escape(a["alias"]) + r"(?![a-z0-9])", t)]


def store(c, feed, body, aliases):
    n = 0
    for e in feedparser.parse(body).entries:
        url, title = (e.get("link") or "").strip(), clean(e.get("title"), 400)
        if not title or not re.match(r"https?://", url):
            continue
        now = datetime.now(timezone.utc)
        at = min(published(e) or now, now)
        s = clean(e.get("summary"), 600)
        with c.transaction():
            r = c.execute("""INSERT INTO content.article (feed_id, publisher, category, title, summary, url, published_at) VALUES (%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (url) DO NOTHING RETURNING id""", (feed["id"], feed["name"], feed["category"], title, s, url, at)).fetchone()
            if r:
                n += 1
                for a in link(title + " " + s, aliases):
                    c.execute("INSERT INTO content.article_link (article_id, instrument_id, sector_id, matched) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING", (r["id"], a["instrument_id"], a["sector_id"], a["alias"]))
    return n


def poll(c, client):
    aliases = c.execute("SELECT * FROM ref.alias").fetchall()
    for f in c.execute("SELECT * FROM content.feed WHERE enabled AND (polled_at IS NULL OR polled_at < now() - poll_seconds * interval '1 second')").fetchall():
        h = {k: v for k, v in (("If-None-Match", f["etag"]), ("If-Modified-Since", f["last_modified"])) if v}; err = None; et, lm = f["etag"], f["last_modified"]
        try:
            r = client.get(f["url"], headers=h)
            if r.status_code == 200:
                print(f["name"], store(c, f, r.content, aliases), "new"); et, lm = r.headers.get("etag"), r.headers.get("last-modified")
            elif r.status_code != 304:
                err = f"HTTP {r.status_code}"
        except httpx.HTTPError as e:
            err = type(e).__name__
        c.execute("UPDATE content.feed SET polled_at = now(), etag = %s, last_modified = %s, last_error = %s WHERE id = %s", (et, lm, err, f["id"]))


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("--once", action="store_true"); once = p.parse_args().once
    with psycopg.connect(WORKER_DSN, autocommit=True, row_factory=dict_row) as c, httpx.Client(timeout=15, follow_redirects=True, headers={"User-Agent": "feed-reader/1.0"}) as h:
        while True:
            poll(c, h)
            if once:
                break
            time.sleep(15)
