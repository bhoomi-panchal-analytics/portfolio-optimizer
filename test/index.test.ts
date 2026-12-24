import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import first from "../migrations/0001_init.sql?raw";
import second from "../migrations/0002_accounts.sql?raw";
import { matcher, parseFeed, published } from "../src/feeds.ts";

const call = async (path: string, init: RequestInit = {}) =>
	exports.default.fetch(new Request(`https://example.com${path}`, { redirect: "manual", ...init }));
let address = 0;
const send = async (cookie: string, method: string, path: string, body?: object, headers = {}) =>
	call(path, {
		method,
		headers: {
			cookie,
			"content-type": "application/json",
			"cf-connecting-ip": `203.0.113.${++address % 250}`,
			...headers,
		},
		...(body ? { body: JSON.stringify(body) } : null),
	});
const key = (c: string) => c.repeat(64);
const cookieOf = (r: Response) => r.headers.get("set-cookie")?.split(";")[0] ?? "";
const join = async (email: string, k = key("a"), code = "test-password") =>
	send("", "POST", "/v1/auth/signup", { name: "Test", email, key: k, code });
const signIn = async (email: string, k: string, ip = {}) =>
	send("", "POST", "/v1/auth/login", { email, key: k }, ip);
const doc = {
	w: { TCS: 60, "M&M": 40 },
	lo: { TCS: 10 },
	hi: { TCS: 70 },
	settings: { o: { win: 3 } },
};
let ana = "";
let ben = "";

beforeAll(async () => {
	for (const file of [first, second]) {
		const statements = file.replaceAll(/^--.*$/gm, "").split(/;\s*$/m);
		await env.DB.batch(statements.filter((s) => s.trim()).map((s) => env.DB.prepare(s)));
	}
	ana = cookieOf(await join("ana@example.test"));
	ben = cookieOf(await join("ben@example.test"));
});

describe("accounts", () => {
	it("shows the app only to signed-in people", async () => {
		for (const path of ["/", "/index.html"]) {
			expect((await call(path)).headers.get("location")).toBe("/login");
		}
		for (const path of ["market", "state", "portfolios", "headlines", "me", "me/export", "nope"]) {
			expect([path, (await call(`/v1/${path}`)).status]).toEqual([path, 401]);
		}
		for (const path of ["/login", "/signup", "/forgot"]) {
			const r = await call(path);
			expect([path, r.status]).toEqual([path, 200]);
			expect(await r.text()).toContain("auth.js");
			expect((await send(ana, "GET", path)).headers.get("location")).toBe("/");
		}
		expect((await send(ana, "GET", "/")).status).toBe(200);
		expect((await call("/v1/health")).status).toBe(200);
	});
	it("needs the invite code, a valid email and a free one", async () => {
		expect((await join("x@example.test", key("a"), "wrong")).status).toBe(403);
		expect((await join("not-an-email")).status).toBe(422);
		expect((await join("ANA@example.test")).status).toBe(409);
		expect((await join("x@example.test", "password")).status).toBe(422);
	});
	it("stores neither the key nor the session token", async () => {
		const users = JSON.stringify((await env.DB.prepare("SELECT * FROM app_user").all()).results);
		const sessions = JSON.stringify(
			(await env.DB.prepare("SELECT * FROM user_session").all()).results,
		);
		expect(users).not.toContain(key("a"));
		expect(sessions).not.toContain(ana.split("=")[1]);
	});
	it("signs in and out", async () => {
		expect((await signIn("ana@example.test", key("b"))).status).toBe(401);
		expect((await signIn("nobody@example.test", key("a"))).status).toBe(401);
		const c = cookieOf(await signIn(" Ana@Example.test ", key("a")));
		expect((await send(c, "GET", "/v1/me")).status).toBe(200);
		expect((await send(c, "POST", "/v1/auth/logout")).status).toBe(204);
		expect((await send(c, "GET", "/v1/me")).status).toBe(401);
	});
	it("stops guessing from one address, and against one account from many", async () => {
		const ip = { "cf-connecting-ip": "198.51.100.1" };
		for (let i = 0; i < 8; i++) {
			expect((await signIn("nobody@example.test", key("c"), ip)).status).toBe(401);
		}
		expect((await signIn("ana@example.test", key("a"), ip)).status).toBe(429);
		expect((await signIn("ana@example.test", key("a"))).status).toBe(200);
		await join("target@example.test");
		for (let i = 0; i < 30; i++) {
			await signIn("target@example.test", key("c"));
		}
		expect((await signIn("target@example.test", key("a"))).status).toBe(429);
	});
	it("resets a password once with the recovery code and signs out other devices", async () => {
		const r = await join("cara@example.test");
		const old = cookieOf(r);
		const { recovery } = await r.json<{ recovery: string }>();
		expect(recovery).toMatch(/^([0-9A-Z]{5}-){3}[0-9A-Z]{5}$/);
		const reset = async (code: string) =>
			send("", "POST", "/v1/auth/reset", {
				email: "cara@example.test",
				key: key("d"),
				recovery: code,
			});
		expect((await reset("AAAAA-AAAAA-AAAAA-AAAAA")).status).toBe(401);
		expect((await reset(recovery.toLowerCase().replaceAll("-", " "))).status).toBe(200);
		expect((await reset(recovery)).status).toBe(401);
		expect((await send(old, "GET", "/v1/me")).status).toBe(401);
		expect((await signIn("cara@example.test", key("a"))).status).toBe(401);
		expect((await signIn("cara@example.test", key("d"))).status).toBe(200);
	});
	it("edits the profile, email and password", async () => {
		const c = cookieOf(await join("dev@example.test"));
		const other = cookieOf(await signIn("dev@example.test", key("a")));
		const r = await send(c, "PATCH", "/v1/me", {
			name: "Dev",
			profile: { city: "Pune", birth_year: "1990", admin: "yes" },
		});
		expect(await r.json()).toMatchObject({
			name: "Dev",
			profile: { city: "Pune", birth_year: "1990" },
		});
		expect((await send(c, "PATCH", "/v1/me", { name: "" })).status).toBe(422);
		const change = async (k: string, email: string) =>
			send(c, "POST", "/v1/me/credentials", { key: k, email, new_key: key("e") });
		expect((await change(key("b"), "dev2@example.test")).status).toBe(403);
		expect((await change(key("a"), "ana@example.test")).status).toBe(409);
		expect((await change(key("a"), "dev2@example.test")).status).toBe(200);
		expect((await send(other, "GET", "/v1/me")).status).toBe(401);
		expect((await send(c, "GET", "/v1/me")).status).toBe(200);
		expect((await signIn("dev2@example.test", key("e"))).status).toBe(200);
	});
	it("deletes an account with everything in it", async () => {
		const c = cookieOf(await join("eve@example.test"));
		const p = await (
			await send(c, "POST", "/v1/portfolios", { name: "Gone", doc })
		).json<{ id: string }>();
		await send(c, "POST", `/v1/portfolios/${p.id}/versions`, doc);
		await send(c, "PUT", "/v1/state", { rev: 0, state: {} });
		expect((await send(c, "POST", "/v1/me/delete", { key: key("b") })).status).toBe(403);
		expect((await send(c, "POST", "/v1/me/delete", { key: key("a") })).status).toBe(204);
		expect((await send(c, "GET", "/v1/me")).status).toBe(401);
		const left = await env.DB.prepare(
			"SELECT (SELECT count(*) FROM portfolio) + (SELECT count(*) FROM portfolio_version) + (SELECT count(*) FROM target_weight) + (SELECT count(*) FROM user_state) AS n",
		).first("n");
		expect(left).toBe(0);
	});
	it("refuses writes from another site", async () => {
		const r = await send(
			ana,
			"PUT",
			"/v1/state",
			{ rev: 0, state: {} },
			{ origin: "https://evil.example" },
		);
		expect(r.status).toBe(403);
	});
});

describe("portfolios", () => {
	it("starts empty, then keeps details, limits and purchases", async () => {
		expect(await (await send(ana, "GET", "/v1/portfolios")).json()).toEqual([]);
		const full = {
			...doc,
			info: { purpose: "Retirement", about: "Long run", cash: 500 },
			pos: { TCS: { units: 10, price: 3000.5, date: "2025-04-01", note: "First buy" } },
		};
		const r = await send(ana, "POST", "/v1/portfolios", { name: " Core ", doc: full });
		expect(r.status).toBe(201);
		const p = await r.json<{ id: string }>();
		expect(p).toMatchObject({ name: "Core", rev: 1, doc: full });
		expect((await send(ana, "POST", "/v1/portfolios", { name: "core", doc })).status).toBe(422);
		expect(
			await (
				await send(ana, "PUT", `/v1/portfolios/${p.id}`, { rev: 1, name: "Core 2", doc })
			).json(),
		).toEqual({ rev: 2 });
		expect(
			(await send(ana, "PUT", `/v1/portfolios/${p.id}`, { rev: 1, name: "Old tab", doc })).status,
		).toBe(409);
	});
	it("never shows or changes another person's portfolio", async () => {
		const p = await (
			await send(ana, "POST", "/v1/portfolios", { name: "Private", doc })
		).json<{ id: string }>();
		const v = await (
			await send(ana, "POST", `/v1/portfolios/${p.id}/versions`, doc)
		).json<{ id: string }>();
		const at = `/v1/portfolios/${p.id}`;
		expect(await (await send(ben, "GET", "/v1/portfolios")).json()).toEqual([]);
		expect((await send(ben, "GET", at)).status).toBe(404);
		expect((await send(ben, "PUT", at, { rev: 1, name: "Mine", doc })).status).toBe(404);
		expect((await send(ben, "DELETE", at)).status).toBe(404);
		expect((await send(ben, "POST", `${at}/versions`, doc)).status).toBe(404);
		expect(await (await send(ben, "GET", `${at}/versions`)).json()).toEqual([]);
		expect((await send(ben, "DELETE", `${at}/versions/${v.id}`)).status).toBe(404);
		expect(await (await send(ben, "GET", "/v1/me/export")).text()).not.toContain("Private");
		expect(await (await send(ana, "GET", "/v1/me/export")).text()).toContain("Private");
		expect((await send(ben, "POST", "/v1/portfolios", { name: "Private", doc })).status).toBe(201);
	});
	it("numbers versions and deletes them", async () => {
		const p = await (
			await send(ana, "POST", "/v1/portfolios", { name: "Versions", doc })
		).json<{ id: string }>();
		const at = `/v1/portfolios/${p.id}/versions`;
		await send(ana, "POST", at, doc);
		const b = await (await send(ana, "POST", at, doc)).json<{ id: string }>();
		expect(b).toMatchObject({ version_no: 2, w: doc.w, lo: doc.lo, hi: doc.hi });
		expect((await send(ana, "DELETE", `${at}/${b.id}`)).status).toBe(204);
		expect(await (await send(ana, "GET", at)).json()).toHaveLength(1);
		expect((await send(ana, "DELETE", `/v1/portfolios/${p.id}`)).status).toBe(204);
	});
	it("explains what is wrong with a bad save", async () => {
		const bad = [
			{},
			{ name: "", doc },
			{ name: "x" },
			{ name: "x", doc: { w: { TCS: 101 } } },
			{ name: "x", doc: { w: { TCS: "1" } } },
			{ name: "x", doc: { w: { "<b>": 1 } } },
			{ name: "x", doc: { pos: { TCS: { units: -1, price: 1 } } } },
			{ name: "x", doc: { pos: { TCS: { units: 1, price: 1, date: "2026-13-45" } } } },
			{ name: "x", doc: { info: { about: "a".repeat(501) } } },
		];
		for (const b of bad) {
			expect([b, (await send(ana, "POST", "/v1/portfolios", b)).status]).toEqual([b, 422]);
		}
	});
	it("keeps page settings apart and safe from an old tab", async () => {
		const put = async (rev: number, a: number) =>
			send(ana, "PUT", "/v1/state", { rev, state: { a } });
		expect(await (await put(0, 1)).json()).toEqual({ rev: 1 });
		expect(await (await put(1, 2)).json()).toEqual({ rev: 2 });
		expect((await put(1, 9)).status).toBe(409);
		expect((await put(0, 9)).status).toBe(409);
		expect(await (await send(ana, "GET", "/v1/state")).json()).toEqual({ rev: 2, state: { a: 2 } });
		expect(await (await send(ben, "GET", "/v1/state")).json()).toEqual({ rev: 0, state: null });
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
