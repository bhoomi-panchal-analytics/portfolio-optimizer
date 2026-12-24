import { body, text } from "./auth.ts";
import type { Session } from "./auth.ts";
import { HttpError, isObject, parse } from "./http.ts";
import type { Json, JsonObject } from "./http.ts";

type PortfolioRow = {
	id: string;
	name: string;
	doc: string;
	rev: number;
	created_at: number;
	updated_at: number;
};
type VersionRow = {
	id: string;
	portfolio_id: string;
	version_no: number;
	created_at: number;
	weights: string;
};
type Weight = [code: string, weight: number, min: number | null, max: number | null];
const MAX_PORTFOLIOS = 50;
const DOC_LIMIT = 1_200_000;
const DUPLICATE = "You already have a portfolio with that name.";

const shape = ({ doc, ...p }: PortfolioRow) => ({ ...p, doc: parse<Json>(doc) });

function numbers(
	value: Json | undefined,
	codes: Set<string>,
	label: string,
): Record<string, number> {
	const out: Record<string, number> = {};
	if (value === undefined) {
		return out;
	}
	if (!isObject(value)) {
		throw new HttpError(422, `${label} must be an object.`);
	}
	for (const [code, v] of Object.entries(value)) {
		if (typeof v !== "number" || !(v >= 0 && v <= 100)) {
			throw new HttpError(422, `${label} for ${code.slice(0, 32)} must be between 0 and 100.`);
		}
		if (codes.has(code)) {
			out[code] = v;
		}
	}
	return out;
}

/** What you bought: units, average price, date and a note. */
function purchases(value: Json | undefined): JsonObject {
	const out: JsonObject = {};
	if (value === undefined) {
		return out;
	}
	if (!isObject(value) || Object.keys(value).length > 200) {
		throw new HttpError(422, "The purchases are not valid.");
	}
	for (const [code, p] of Object.entries(value)) {
		checkCode(code);
		if (!isObject(p)) {
			throw new HttpError(422, `The purchase of ${code} is not valid.`);
		}
		const { units, price } = p;
		if (
			typeof units !== "number" ||
			typeof price !== "number" ||
			!(units >= 0 && units <= 1e12 && price >= 0 && price <= 1e12)
		) {
			throw new HttpError(422, `Units and price for ${code} must be zero or more.`);
		}
		const date = text(p.date ?? "", "the date", 0, 10);
		if (date && !(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)))) {
			throw new HttpError(422, `The date for ${code} is not valid.`);
		}
		out[code] = { units, price, date, note: text(p.note ?? "", "The note", 0, 300) };
	}
	return out;
}
function checkCode(code: string) {
	if (!/^[\w&.\- ]{1,32}$/.test(code) || code === "__proto__") {
		throw new HttpError(422, "A holding code is not valid.");
	}
}

function details(value: Json | undefined): JsonObject {
	const v = isObject(value) ? value : {};
	const limits: Array<[string, number]> = [
		["purpose", 40],
		["about", 500],
		["account", 80],
		["risk", 40],
		["review", 20],
		["begun", 10],
	];
	const out: JsonObject = Object.fromEntries(
		limits.map(([k, max]) => [k, text(v[k] ?? "", k, 0, max)]),
	);
	const { cash } = v;
	out.cash = typeof cash === "number" && cash >= 0 && cash <= 1e15 ? cash : 0;
	return out;
}

function document(value: Json | undefined): string {
	if (!isObject(value)) {
		throw new HttpError(422, "Send the portfolio.");
	}
	const w = isObject(value.w) ? value.w : {};
	const codes = Object.keys(w);
	if (codes.length > 200) {
		throw new HttpError(422, "A portfolio can have up to 200 holdings.");
	}
	codes.forEach(checkCode);
	const known = new Set(codes);
	return JSON.stringify({
		info: details(value.info),
		w: numbers(w, known, "Weight"),
		lo: numbers(value.lo, known, "Minimum"),
		hi: numbers(value.hi, known, "Maximum"),
		pos: purchases(value.pos),
		settings: isObject(value.settings) ? value.settings : {},
	});
}

/** Every query names the user, so nobody can reach another person's rows by guessing an id. */
async function owned(env: Env, s: Session, id: string): Promise<PortfolioRow> {
	const row = await env.DB.prepare(
		"SELECT id, name, doc, rev, created_at, updated_at FROM portfolio WHERE id = ? AND user_id = ?",
	)
		.bind(id, s.user_id)
		.first<PortfolioRow>();
	if (!row) {
		throw new HttpError(404, "That portfolio does not exist.");
	}
	return row;
}

export async function listPortfolios(env: Env, s: Session) {
	const { results } = await env.DB.prepare(
		"SELECT id, name, doc, rev, created_at, updated_at FROM portfolio WHERE user_id = ? ORDER BY created_at",
	)
		.bind(s.user_id)
		.all<PortfolioRow>();
	return results.map(shape);
}

async function create(request: Request, env: Env, s: Session): Promise<Response> {
	const b = await body(request, DOC_LIMIT);
	const name = text(b.name, "a name for the portfolio", 1, 80);
	const doc = document(b.doc);
	const n = await env.DB.prepare("SELECT count(*) AS n FROM portfolio WHERE user_id = ?")
		.bind(s.user_id)
		.first<number>("n");
	if ((n ?? 0) >= MAX_PORTFOLIOS) {
		throw new HttpError(422, `You can keep up to ${MAX_PORTFOLIOS} portfolios. Delete one first.`);
	}
	const now = Date.now();
	const id = await env.DB.prepare(
		"INSERT INTO portfolio (id, user_id, name, doc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, name) DO NOTHING RETURNING id",
	)
		.bind(crypto.randomUUID(), s.user_id, name, doc, now, now)
		.first<string>("id");
	if (!id) {
		throw new HttpError(422, DUPLICATE);
	}
	return Response.json(shape(await owned(env, s, id)), { status: 201 });
}

/** Saves only over the revision this browser last saw, so two tabs cannot silently undo each other. */
async function update(request: Request, env: Env, s: Session, id: string): Promise<Response> {
	const b = await body(request, DOC_LIMIT);
	if (typeof b.rev !== "number") {
		throw new HttpError(422, "Send rev.");
	}
	const name = text(b.name, "a name for the portfolio", 1, 80);
	const doc = document(b.doc);
	const taken = await env.DB.prepare(
		"SELECT 1 AS n FROM portfolio WHERE user_id = ? AND name = ? AND id <> ?",
	)
		.bind(s.user_id, name, id)
		.first();
	if (taken) {
		throw new HttpError(422, DUPLICATE);
	}
	const rev = await env.DB.prepare(
		"UPDATE portfolio SET name = ?, doc = ?, rev = rev + 1, updated_at = ? WHERE id = ? AND user_id = ? AND rev = ? RETURNING rev",
	)
		.bind(name, doc, Date.now(), id, s.user_id, b.rev)
		.first<number>("rev");
	if (rev === null) {
		await owned(env, s, id);
		throw new HttpError(409, "Changed in another tab or device.");
	}
	return Response.json({ rev });
}

const versionShape = ({ weights, ...v }: VersionRow) => {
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
async function versions(env: Env, s: Session, id: string) {
	const { results } = await env.DB.prepare(
		`SELECT v.id, v.portfolio_id, v.version_no, v.created_at,
			(SELECT json_group_array(json_array(code, weight, min_weight, max_weight)) FROM target_weight WHERE version_id = v.id) AS weights
			FROM portfolio_version v JOIN portfolio p ON p.id = v.portfolio_id
			WHERE v.portfolio_id = ? AND p.user_id = ? ORDER BY v.version_no DESC LIMIT 100`,
	)
		.bind(id, s.user_id)
		.all<VersionRow>();
	return results.map(versionShape);
}

async function saveVersion(request: Request, env: Env, s: Session, id: string): Promise<Response> {
	const b = await body(request, 50_000);
	await owned(env, s, id);
	const given = isObject(b.w) ? b.w : {};
	const codes = Object.keys(given);
	if (!codes.length || codes.length > 200) {
		throw new HttpError(422, "Add at least one holding first.");
	}
	codes.forEach(checkCode);
	const known = new Set(codes);
	const w = numbers(given, known, "Weight");
	const lo = numbers(b.lo, known, "Minimum");
	const hi = numbers(b.hi, known, "Maximum");
	const vid = crypto.randomUUID();
	// One batch is one transaction: either the whole version is saved or none of it.
	await env.DB.batch([
		env.DB.prepare(
			"INSERT INTO portfolio_version (id, portfolio_id, version_no, created_at) SELECT ?1, ?2, 1 + coalesce(max(version_no), 0), ?3 FROM portfolio_version WHERE portfolio_id = ?2",
		).bind(vid, id, Date.now()),
		env.DB.prepare(
			"INSERT INTO target_weight (version_id, code, weight, min_weight, max_weight) SELECT ?1, value ->> 0, value ->> 1, value ->> 2, value ->> 3 FROM json_each(?2)",
		).bind(vid, JSON.stringify(codes.map((c) => [c, w[c], lo[c] ?? null, hi[c] ?? null]))),
	]);
	const [latest] = await versions(env, s, id);
	return Response.json(latest, { status: 201 });
}

export async function portfolios(
	request: Request,
	env: Env,
	s: Session,
	id: string,
	sub: string,
	vid: string,
): Promise<Response> {
	const route = `${request.method} ${id ? "one" : "all"}${sub ? `/${sub}` : ""}${vid ? "/one" : ""}`;
	switch (route) {
		case "GET all":
			return Response.json(await listPortfolios(env, s));
		case "POST all":
			return create(request, env, s);
		case "GET one":
			return Response.json(shape(await owned(env, s, id)));
		case "PUT one":
			return update(request, env, s, id);
		case "DELETE one": {
			const gone = await env.DB.prepare(
				"DELETE FROM portfolio WHERE id = ? AND user_id = ? RETURNING id",
			)
				.bind(id, s.user_id)
				.first();
			if (!gone) {
				throw new HttpError(404, "That portfolio does not exist.");
			}
			return new Response(null, { status: 204 });
		}
		case "GET one/versions":
			return Response.json(await versions(env, s, id));
		case "POST one/versions":
			return saveVersion(request, env, s, id);
		case "DELETE one/versions/one": {
			const gone = await env.DB.prepare(
				"DELETE FROM portfolio_version WHERE id = ? AND portfolio_id IN (SELECT id FROM portfolio WHERE id = ? AND user_id = ?) RETURNING id",
			)
				.bind(vid, id, s.user_id)
				.first();
			if (!gone) {
				throw new HttpError(404, "That version does not exist.");
			}
			return new Response(null, { status: 204 });
		}
		default:
			throw new HttpError(404, "No such address.");
	}
}

/** Everything stored about one person, for download. */
export async function exportAll(env: Env, s: Session): Promise<Response> {
	const [user, state, list] = await Promise.all([
		env.DB.prepare("SELECT email, name, profile, created_at FROM app_user WHERE id = ?")
			.bind(s.user_id)
			.first<{ profile: string }>(),
		env.DB.prepare("SELECT body FROM user_state WHERE user_id = ?")
			.bind(s.user_id)
			.first<string>("body"),
		listPortfolios(env, s),
	]);
	const all = [];
	for (const p of list) {
		all.push({ ...p, versions: await versions(env, s, p.id) });
	}
	return Response.json(
		{
			account: { ...user, profile: parse<Json>(user?.profile ?? "{}") },
			settings: parse<Json>(state ?? "null"),
			portfolios: all,
		},
		{ headers: { "content-disposition": 'attachment; filename="quantedge-data.json"' } },
	);
}
