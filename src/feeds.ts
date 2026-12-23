import { parse, readText } from "./http.ts";

type Feed = {
	id: number;
	name: string;
	url: string;
	category: string;
	etag: string | null;
	last_modified: string | null;
};
export type Item = { url: string; title: string; summary: string; at: number };

const NAMED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	rsquo: "’",
	lsquo: "‘",
	ldquo: "“",
	rdquo: "”",
	ndash: "–",
	mdash: "—",
	hellip: "…",
};
const entities = (s: string) =>
	s.replaceAll(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, e: string) => {
		if (!e.startsWith("#")) {
			return NAMED[e.toLowerCase()] ?? whole;
		}
		const n = /^#x/i.test(e) ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
		return n > 0 && n <= 0x10_ff_ff ? String.fromCodePoint(n) : "";
	});
/** Plain text: the site escapes it again before showing it. */
const clean = (s: string, limit: number) =>
	entities(entities(s.replaceAll(/<!\[CDATA\[|\]\]>/g, "")).replaceAll(/<[^>]*>/g, " "))
		.replaceAll(/\s+/g, " ")
		.trim()
		.slice(0, limit);
const tag = (xml: string, name: string) =>
	new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(xml)?.[1] ?? "";

/** RBI and SEBI leave out the time zone, or a time. Their clocks are Indian time. */
export function published(text: string, now: number): number {
	const s = text.trim().replace(",", " ").replaceAll(/\s+/g, " ");
	if (!s) {
		return now;
	}
	const zoned = /(?:[+-]\d{2}:?\d{2}|GMT|UTC|Z|[ECMP][SD]T)$/i.test(s);
	const time = /\d{1,2}:\d{2}/.test(s);
	const t = Date.parse(
		zoned && time ? s : `${s.replace(/ ?[+-]\d{2}:?\d{2}$/, "")}${time ? "" : " 00:00:00"} +0530`,
	);
	return Number.isFinite(t) ? Math.min(t, now) : now;
}

export function parseFeed(xml: string, now: number): Array<Item> {
	const out: Array<Item> = [];
	for (const [, body = ""] of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
		const url = clean(tag(body, "link"), 1000);
		const title = clean(tag(body, "title"), 300);
		if (!title || !/^https?:\/\//.test(url)) {
			continue;
		}
		const at = published(clean(tag(body, "pubDate"), 80), now);
		out.push({ url, title, summary: clean(tag(body, "description"), 300), at });
		if (out.length === 60) {
			break;
		}
	}
	return out;
}

/** Whole words only, so "gail" does not match "against". */
export function matcher(alias: Record<string, string>): (text: string) => Array<string> {
	const words = Object.keys(alias)
		.sort((a, b) => b.length - a.length)
		.map((w) => w.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
	const re = new RegExp(`(?<![a-z0-9])(?:${words.join("|")})(?![a-z0-9])`, "g");
	return (text) => [
		...new Set((text.toLowerCase().match(re) ?? []).flatMap((w) => alias[w] ?? [])),
	];
}

/** Polls the feed that has waited longest. One a run keeps each run inside the free plan's CPU limit. */
export async function pollNext(db: D1Database, now: number): Promise<void> {
	const feed = await db
		.prepare(
			"SELECT id, name, url, category, etag, last_modified FROM feed ORDER BY polled_at LIMIT 1",
		)
		.first<Feed>();
	if (!feed) {
		return;
	}
	let { etag, last_modified: modified } = feed;
	let error: string | null = null;
	let added = 0;
	try {
		const headers = new Headers({ "user-agent": "feed-reader/1.0" });
		if (etag) {
			headers.set("if-none-match", etag);
		}
		if (modified) {
			headers.set("if-modified-since", modified);
		}
		const response = await fetch(feed.url, { headers, signal: AbortSignal.timeout(15_000) });
		if (response.ok) {
			added = await store(db, feed, parseFeed(await readText(response.body, 2_000_000), now));
			etag = response.headers.get("etag");
			modified = response.headers.get("last-modified");
		} else {
			await response.body?.cancel();
			if (response.status !== 304) {
				error = `HTTP ${response.status}`;
			}
		}
	} catch (error_) {
		error = error_ instanceof Error ? error_.name : "Error";
	}
	await db.batch([
		db
			.prepare(
				"UPDATE feed SET polled_at = ?, etag = ?, last_modified = ?, last_error = ? WHERE id = ?",
			)
			.bind(now, etag, modified, error, feed.id),
		db.prepare("DELETE FROM article WHERE published_at < ?").bind(now - 60 * 864e5),
	]);
	console.log(JSON.stringify({ event: "feed", feed: feed.name, added, error }));
}

async function store(db: D1Database, feed: Feed, items: Array<Item>): Promise<number> {
	if (!items.length) {
		return 0;
	}
	const known = await db
		.prepare("SELECT url FROM article WHERE url IN (SELECT value FROM json_each(?))")
		.bind(JSON.stringify(items.map((i) => i.url)))
		.all<{ url: string }>();
	const seen = new Set(known.results.map((r) => r.url));
	const fresh = items.filter((i) => !seen.has(i.url) && seen.add(i.url));
	if (!fresh.length) {
		return 0;
	}
	const alias = await db
		.prepare("SELECT body FROM market_doc WHERE key = 'alias'")
		.first<string>("body");
	const find = matcher(parse<Record<string, string>>(alias ?? "{}"));
	const insert = db.prepare(
		"INSERT INTO article (feed_id, url, title, summary, category, codes, published_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (url) DO NOTHING",
	);
	await db.batch(
		fresh.map((i) => {
			const codes = find(`${i.title} ${i.summary}`).slice(0, 4);
			return insert.bind(
				feed.id,
				i.url,
				i.title,
				i.summary,
				feed.category,
				JSON.stringify(codes),
				i.at,
			);
		}),
	);
	return fresh.length;
}
