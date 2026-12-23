import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import migration from "../migrations/0001_init.sql?raw";
import { matcher, parseFeed, published } from "../src/feeds.ts";

const site = "https://example.com";
const call = async (path: string, init: RequestInit = {}) =>
	exports.default.fetch(new Request(site + path, { redirect: "manual", ...init }));
const signIn = async (password: string, ip = "203.0.113.1") =>
	call("/login", {
		method: "POST",
		headers: { "cf-connecting-ip": ip },
		body: new URLSearchParams({ password }),
	});
let cookie = "";
const send = async (method: string, path: string, body?: object, headers = {}) =>
	call(path, {
		method,
		headers: { cookie, "content-type": "application/json", ...headers },
		...(body ? { body: JSON.stringify(body) } : null),
	});

beforeAll(async () => {
	const statements = migration.replaceAll(/^--.*$/gm, "").split(/;\s*$/m);
	await env.DB.batch(statements.filter((s) => s.trim()).map((s) => env.DB.prepare(s)));
	cookie = (await signIn("test-password")).headers.get("set-cookie")?.split(";")[0] ?? "";
});

describe("password", () => {
	it("keeps every page, file and API address behind the login", async () => {
		for (const path of [
			"/",
			"/index.html",
			"/views.js",
			"/data.js",
			"/nothing",
			"//views.js",
			"/v1",
		]) {
			const r = await call(path);
			expect([path, r.status, r.headers.get("location")]).toEqual([path, 303, "/login"]);
		}
		for (const path of ["/v1/market", "/v1/state", "/v1/versions", "/v1/headlines", "/v1/nope"]) {
			expect((await call(path)).status).toBe(401);
		}
		expect((await call("/v1/health")).status).toBe(200);
	});
	it("opens the site with the right password", async () => {
		expect(cookie).toMatch(/^__Host-session=\d{13}\.[0-9a-f]{64}$/);
		const r = await send("GET", "/");
		expect(r.status).toBe(200);
		expect(await r.text()).toContain("QuantEdge");
		expect(r.headers.get("cache-control")).toBe("private, no-cache");
	});
	it("refuses forged and expired sessions", async () => {
		const [, token = ""] = cookie.split("=");
		const [expires = "", signature = ""] = token.split(".");
		for (const t of [
			`${Number(expires) + 1}.${signature}`,
			`1000000000000.${signature}`,
			`${expires}.${"0".repeat(64)}`,
		]) {
			expect((await call("/v1/state", { headers: { cookie: `__Host-session=${t}` } })).status).toBe(
				401,
			);
		}
	});
	it("stops guessing after eight tries, for that address only", async () => {
		for (let i = 0; i < 8; i++) {
			expect((await signIn("wrong", "203.0.113.9")).status).toBe(401);
		}
		expect((await signIn("test-password", "203.0.113.9")).status).toBe(429);
		expect((await signIn("test-password", "203.0.113.10")).status).toBe(303);
	});
	it("refuses writes from another site", async () => {
		const r = await send(
			"PUT",
			"/v1/state",
			{ rev: 0, state: {} },
			{ origin: "https://evil.example" },
		);
		expect(r.status).toBe(403);
	});
});

describe("portfolios", () => {
	it("numbers versions, keeps limits, and removes an empty portfolio", async () => {
		const body = { name: "Core", w: { TCS: 60, "M&M": 40 }, lo: { TCS: 10 }, hi: { TCS: 70 } };
		const a = await (await send("POST", "/v1/versions", body)).json<{ id: string }>();
		const r = await send("POST", "/v1/versions", { ...body, name: "core" });
		expect(r.status).toBe(201);
		const b = await r.json<{ id: string }>();
		expect(b).toMatchObject({
			version_no: 2,
			name: "Core",
			w: body.w,
			lo: { TCS: 10 },
			hi: { TCS: 70 },
		});
		expect(await (await send("GET", "/v1/versions")).json()).toHaveLength(2);
		for (const { id } of [a, b]) {
			expect((await send("DELETE", `/v1/versions/${id}`)).status).toBe(204);
		}
		expect((await send("GET", `/v1/versions/${a.id}`)).status).toBe(404);
		expect(
			await env.DB.prepare(
				"SELECT (SELECT count(*) FROM portfolio) + (SELECT count(*) FROM target_weight) AS n",
			).first("n"),
		).toBe(0);
	});
	it("explains what is wrong with a bad save", async () => {
		const bad = [
			{},
			{ name: "x", w: {} },
			{ name: "", w: { TCS: 1 } },
			{ name: "x", w: { TCS: 101 } },
			{ name: "x", w: { TCS: "1" } },
			{ name: "x", w: { "<b>": 1 } },
		];
		for (const body of bad) {
			const r = await send("POST", "/v1/versions", body);
			expect([body, r.status]).toEqual([body, 422]);
		}
	});
	it("does not let an old tab overwrite newer work", async () => {
		expect(await (await send("PUT", "/v1/state", { rev: 0, state: { a: 1 } })).json()).toEqual({
			rev: 1,
		});
		expect(await (await send("PUT", "/v1/state", { rev: 1, state: { a: 2 } })).json()).toEqual({
			rev: 2,
		});
		expect((await send("PUT", "/v1/state", { rev: 1, state: { a: 9 } })).status).toBe(409);
		expect((await send("PUT", "/v1/state", { rev: 0, state: { a: 9 } })).status).toBe(409);
		expect(await (await send("GET", "/v1/state")).json()).toMatchObject({
			rev: 2,
			state: { a: 2 },
		});
	});
});

describe("headlines", () => {
	const now = Date.UTC(2026, 11, 23, 12);
	it("reads the date styles the feeds use", () => {
		expect(published("Tue, 22 Dec 2026 09:00:00 GMT", now)).toBe(Date.UTC(2026, 11, 22, 9));
		expect(published("Tue, 22 Dec 2026 09:00:00 +0530", now)).toBe(Date.UTC(2026, 11, 22, 3, 30));
		expect(published("Tue, 22 Dec 2026 18:15:00", now)).toBe(Date.UTC(2026, 11, 22, 12, 45));
		expect(published("22 Dec, 2026 +0530", now)).toBe(Date.UTC(2026, 11, 21, 18, 30));
		expect(published("22 Dec, 2027", now)).toBe(now);
		expect(published("rubbish", now)).toBe(now);
	});
	it("turns markup into plain text and drops unsafe links", () => {
		const xml = `<rss><item><title><![CDATA[Gold &amp; silver <b>rise</b>]]></title><link>https://a.example/1?x=1&amp;y=2</link><description>&lt;p&gt;Up 2%&lt;/p&gt;</description><pubDate>Tue, 22 Dec 2026 09:00:00 GMT</pubDate></item><item><title>Bad</title><link>javascript:alert(1)</link></item></rss>`;
		expect(parseFeed(xml, now)).toEqual([
			{
				url: "https://a.example/1?x=1&y=2",
				title: "Gold & silver rise",
				summary: "Up 2%",
				at: Date.UTC(2026, 11, 22, 9),
			},
		]);
	});
	it("matches whole words only", () => {
		const find = matcher({ gail: "GAIL", gold: "GOLD", "m&m": "M&M" });
		expect(find("Rupee against dollar; Gold and M&M gain, gold up")).toEqual(["GOLD", "M&M"]);
	});
});
