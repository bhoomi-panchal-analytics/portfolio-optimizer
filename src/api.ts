import { account, body, me } from "./auth.ts";
import type { Session } from "./auth.ts";
import { HttpError, isObject, parse } from "./http.ts";
import type { Json } from "./http.ts";
import { exportAll, portfolios } from "./portfolios.ts";

type InstrumentRow = {
	kind: "stock" | "asset" | "series";
	code: string;
	meta: string;
	returns: string;
	returns_scale: number;
	local_returns: string | null;
	local_scale: number | null;
};
const json = (body: object, status = 200) => Response.json(body, { status });
const doc = (env: Env, key: string) =>
	env.DB.prepare("SELECT body FROM market_doc WHERE key = ?").bind(key).first<string>("body");

/** Everything the site needs to draw the market. The browser keeps it until the version changes. */
async function market(request: Request, env: Env): Promise<Response> {
	const version = await doc(env, "version");
	if (!version) {
		throw new HttpError(503, "No market data is loaded.");
	}
	const etag = `W/"${version}"`;
	const headers = { etag, "cache-control": "private, no-cache" };
	if (request.headers.get("if-none-match") === etag) {
		return new Response(null, { status: 304, headers });
	}
	const [rows, dates, flow] = await Promise.all([
		env.DB.prepare(
			"SELECT kind, code, meta, returns, returns_scale, local_returns, local_scale FROM instrument ORDER BY kind, position",
		).all<InstrumentRow>(),
		doc(env, "dates"),
		doc(env, "flow"),
	]);
	// meta, dates and flow are stored as JSON already, so they are placed as they are.
	const list = rows.results.map(
		(r) =>
			`{"kind":"${r.kind}","code":${JSON.stringify(r.code)},"meta":${r.meta},"r":"${r.returns}","rs":${r.returns_scale}${r.local_returns ? `,"l":"${r.local_returns}","ls":${r.local_scale}` : ""}}`,
	);
	return new Response(
		`{"version":"${version}","dates":${dates},"flow":${flow},"instruments":[${list.join(",")}]}`,
		{ headers: { ...headers, "content-type": "application/json" } },
	);
}

async function instruments(url: URL, env: Env): Promise<Response> {
	const q = (url.searchParams.get("q") ?? "").trim().slice(0, 60);
	const { results } = await env.DB.prepare(
		"SELECT code, name, asset_class, sector, source FROM instrument WHERE kind <> 'series' AND (?1 = '' OR instr(lower(code || ' ' || name), lower(?1)) > 0) ORDER BY kind DESC, position",
	)
		.bind(q)
		.all();
	return json(results);
}

async function getState(env: Env, s: Session): Promise<Response> {
	const row = await env.DB.prepare("SELECT rev, body FROM user_state WHERE user_id = ?")
		.bind(s.user_id)
		.first<{ rev: number; body: string }>();
	return json(row ? { rev: row.rev, state: parse<Json>(row.body) } : { rev: 0, state: null });
}

/** Saves only over the revision this browser last saw, so two tabs cannot silently undo each other. */
async function putState(request: Request, env: Env, s: Session): Promise<Response> {
	const b = await body(request, 200_000);
	if (typeof b.rev !== "number" || !isObject(b.state)) {
		throw new HttpError(422, "Send rev and state.");
	}
	const rev = await env.DB.prepare(
		"INSERT INTO user_state (user_id, rev, body, updated_at) SELECT ?1, 1, ?2, ?3 WHERE ?4 = 0 OR EXISTS (SELECT 1 FROM user_state WHERE user_id = ?1) ON CONFLICT (user_id) DO UPDATE SET rev = rev + 1, body = excluded.body, updated_at = excluded.updated_at WHERE user_state.rev = ?4 RETURNING rev",
	)
		.bind(s.user_id, JSON.stringify(b.state), Date.now(), b.rev)
		.first<number>("rev");
	if (rev === null) {
		throw new HttpError(409, "Changed in another tab or device.");
	}
	return json({ rev });
}

async function headlines(url: URL, env: Env): Promise<Response> {
	const limit = Math.min(
		200,
		Math.max(1, Math.trunc(Number(url.searchParams.get("limit"))) || 100),
	);
	const [items, feeds] = await Promise.all([
		env.DB.prepare(
			"SELECT a.title, a.url, a.summary, a.category, a.codes, a.published_at, f.name AS publisher FROM article a JOIN feed f ON f.id = a.feed_id ORDER BY a.published_at DESC LIMIT ?",
		)
			.bind(limit)
			.all<{ codes: string }>(),
		env.DB.prepare("SELECT name, polled_at, last_error FROM feed ORDER BY id").all(),
	]);
	return json({
		items: items.results.map((r) => ({ ...r, codes: parse<Array<string>>(r.codes) })),
		feeds: feeds.results,
	});
}

export async function api(request: Request, url: URL, env: Env, s: Session): Promise<Response> {
	const [, , resource = "", id = "", sub = "", last = "", extra] = url.pathname.split("/");
	if (extra !== undefined) {
		throw new HttpError(404, "No such address.");
	}
	if (resource === "portfolios") {
		return portfolios(request, env, s, id, sub, last);
	}
	if (resource === "me" && !sub) {
		if (request.method !== "GET") {
			return account(request, env, s, id);
		}
		if (id === "export") {
			return exportAll(env, s);
		}
		if (!id) {
			return me(env, s);
		}
	}
	if (!id) {
		switch (`${request.method} ${resource}`) {
			case "GET market":
				return market(request, env);
			case "GET instruments":
				return instruments(url, env);
			case "GET state":
				return getState(env, s);
			case "PUT state":
				return putState(request, env, s);
			case "GET headlines":
				return headlines(url, env);
			default:
		}
	}
	throw new HttpError(404, "No such address.");
}
