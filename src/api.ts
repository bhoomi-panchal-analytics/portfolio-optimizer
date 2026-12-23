import { HttpError, isObject, parse, readJson } from "./http.ts";
import type { Json } from "./http.ts";

type InstrumentRow = {
	kind: "stock" | "asset" | "series";
	code: string;
	meta: string;
	returns: string;
	returns_scale: number;
	local_returns: string | null;
	local_scale: number | null;
};
type VersionRow = {
	id: string;
	portfolio_id: string;
	name: string;
	version_no: number;
	created_at: number;
	weights: string;
};
type Weight = [code: string, weight: number, min: number | null, max: number | null];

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

async function getState(env: Env): Promise<Response> {
	const row = await env.DB.prepare(
		"SELECT rev, body, updated_at FROM app_state WHERE id = 1",
	).first<{
		rev: number;
		body: string;
		updated_at: number;
	}>();
	return json(
		row
			? { rev: row.rev, state: parse<Json>(row.body), updated_at: row.updated_at }
			: { rev: 0, state: null, updated_at: null },
	);
}

/** Saves only over the revision the browser last saw, so two open tabs cannot silently undo each other. */
async function putState(request: Request, env: Env): Promise<Response> {
	const body = await readJson(request, 1_500_000);
	if (!isObject(body) || !Number.isInteger(body.rev) || !isObject(body.state)) {
		throw new HttpError(422, "Send rev and state.");
	}
	const rev = await env.DB.prepare(
		"INSERT INTO app_state (id, rev, body, updated_at) SELECT 1, 1, ?1, ?2 WHERE ?3 = 0 OR EXISTS (SELECT 1 FROM app_state) ON CONFLICT (id) DO UPDATE SET rev = rev + 1, body = excluded.body, updated_at = excluded.updated_at WHERE app_state.rev = ?3 RETURNING rev",
	)
		.bind(JSON.stringify(body.state), Date.now(), body.rev)
		.first<number>("rev");
	if (rev === null) {
		throw new HttpError(409, "Changed in another tab or device.");
	}
	return json({ rev });
}

const VERSIONS = `SELECT v.id, v.portfolio_id, p.name, v.version_no, v.created_at,
	(SELECT json_group_array(json_array(code, weight, min_weight, max_weight)) FROM target_weight WHERE version_id = v.id) AS weights
	FROM portfolio_version v JOIN portfolio p ON p.id = v.portfolio_id`;
const shape = ({ weights, ...v }: VersionRow) => {
	const w: Record<string, number> = {};
	const lo: Record<string, number> = {};
	const hi: Record<string, number> = {};
	for (const [code, weight, min, max] of parse<Array<Weight>>(weights)) {
		w[code] = weight;
		if (min !== null) {
			lo[code] = min;
		}
		if (max !== null) {
			hi[code] = max;
		}
	}
	return { ...v, w, lo, hi };
};
const version = async (env: Env, id: string) => {
	const row = await env.DB.prepare(`${VERSIONS} WHERE v.id = ?`).bind(id).first<VersionRow>();
	if (!row) {
		throw new HttpError(404, "That version does not exist.");
	}
	return shape(row);
};

function limits(value: Json | undefined, codes: Set<string>, label: string): Map<string, number> {
	if (value === undefined) {
		return new Map();
	}
	if (!isObject(value)) {
		throw new HttpError(422, `${label} must be an object.`);
	}
	const out = new Map<string, number>();
	for (const [code, v] of Object.entries(value)) {
		if (typeof v !== "number" || !(v >= 0 && v <= 100)) {
			throw new HttpError(422, `${label} for ${code.slice(0, 32)} must be between 0 and 100.`);
		}
		if (codes.has(code)) {
			out.set(code, v);
		}
	}
	return out;
}

/** Saves a new version, and creates the portfolio the first time its name is used. */
async function saveVersion(request: Request, env: Env): Promise<Response> {
	const body = await readJson(request, 50_000);
	if (!isObject(body) || !isObject(body.w)) {
		throw new HttpError(422, "Send name and w.");
	}
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > 80) {
		throw new HttpError(422, "Give the portfolio a name of up to 80 characters.");
	}
	const codes = Object.keys(body.w);
	if (!codes.length || codes.length > 150) {
		throw new HttpError(422, "Add 1 to 150 holdings.");
	}
	if (codes.some((c) => !/^[\w&.\- ]{1,32}$/.test(c))) {
		throw new HttpError(422, "A holding code is not valid.");
	}
	const known = new Set(codes);
	const w = limits(body.w, known, "Weight");
	const lo = limits(body.lo, known, "Minimum");
	const hi = limits(body.hi, known, "Maximum");
	const id = crypto.randomUUID();
	const now = Date.now();
	// One batch is one transaction: either the whole version is saved or none of it.
	await env.DB.batch([
		env.DB.prepare(
			"INSERT INTO portfolio (id, name, created_at) VALUES (?, ?, ?) ON CONFLICT (name) DO NOTHING",
		).bind(crypto.randomUUID(), name, now),
		env.DB.prepare(
			"INSERT INTO portfolio_version (id, portfolio_id, version_no, created_at) SELECT ?1, p.id, 1 + coalesce((SELECT max(version_no) FROM portfolio_version WHERE portfolio_id = p.id), 0), ?2 FROM portfolio p WHERE p.name = ?3",
		).bind(id, now, name),
		env.DB.prepare(
			"INSERT INTO target_weight (version_id, code, weight, min_weight, max_weight) SELECT ?1, value ->> 0, value ->> 1, value ->> 2, value ->> 3 FROM json_each(?2)",
		).bind(
			id,
			JSON.stringify(codes.map((c) => [c, w.get(c), lo.get(c) ?? null, hi.get(c) ?? null])),
		),
	]);
	return json(await version(env, id), 201);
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

export async function api(request: Request, url: URL, env: Env): Promise<Response> {
	const [, , resource = "", id = "", extra] = url.pathname.split("/");
	const route = `${request.method} ${resource}${id ? "/:id" : ""}`;
	if (extra !== undefined) {
		throw new HttpError(404, "No such address.");
	}
	switch (route) {
		case "GET market":
			return market(request, env);
		case "GET instruments":
			return instruments(url, env);
		case "GET state":
			return getState(env);
		case "PUT state":
			return putState(request, env);
		case "GET versions": {
			const { results } = await env.DB.prepare(
				`${VERSIONS} ORDER BY v.created_at DESC, v.version_no DESC LIMIT 100`,
			).all<VersionRow>();
			return json(results.map(shape));
		}
		case "POST versions":
			return saveVersion(request, env);
		case "GET versions/:id":
			return json(await version(env, id));
		case "DELETE versions/:id": {
			const gone = await env.DB.prepare(
				"DELETE FROM portfolio_version WHERE id = ? RETURNING portfolio_id",
			)
				.bind(id)
				.first<string>("portfolio_id");
			if (!gone) {
				throw new HttpError(404, "That version does not exist.");
			}
			await env.DB.prepare(
				"DELETE FROM portfolio WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM portfolio_version WHERE portfolio_id = ?1)",
			)
				.bind(gone)
				.run();
			return new Response(null, { status: 204 });
		}
		case "GET headlines":
			return headlines(url, env);
		default:
			throw new HttpError(404, "No such address.");
	}
}
