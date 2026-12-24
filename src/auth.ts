import { HttpError, isObject, parse, readJson } from "./http.ts";
import type { JsonObject } from "./http.ts";

const COOKIE = "__Host-session";
const DAY = 864e5;
const DAYS = 30;
const WINDOW = 15 * 60_000;
const MAX_PER_ADDRESS = 8;
const MAX_PER_ACCOUNT = 30;
const encoder = new TextEncoder();

export type Session = { user_id: string; token_hash: string };

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const digest = async (s: string) =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(s)));
const hash = async (s: string) => hex(await digest(s));
const random = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const same = async (a: string, b: string) =>
	crypto.subtle.timingSafeEqual(await digest(a), await digest(b));

export async function body(request: Request, limit = 20_000): Promise<JsonObject> {
	const value = await readJson(request, limit);
	if (!isObject(value)) {
		throw new HttpError(422, "Send a JSON object.");
	}
	return value;
}

/** Text from a form, trimmed. */
export function text(value: unknown, label: string, min: number, max: number): string {
	const s = typeof value === "string" ? value.trim() : "";
	if (s.length < min) {
		throw new HttpError(422, `Fill in ${label}.`);
	}
	if (s.length > max) {
		throw new HttpError(422, `${label} can be up to ${max} characters.`);
	}
	return s;
}
function email(value: unknown): string {
	const s = text(value, "your email", 1, 200).toLowerCase();
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) {
		throw new HttpError(422, "That email address does not look right.");
	}
	return s;
}
/** The browser sends a key made from the password, never the password. */
function passwordKey(value: unknown): string {
	if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
		throw new HttpError(422, "Enter your password.");
	}
	return value;
}

async function newPassword(key: string) {
	const salt = random(16);
	return { salt, hash: await hash(`${salt}:${key}`) };
}
/** 100 random bits, in letters and digits that are hard to misread. */
async function newRecovery() {
	const letters = "ABCDEFGHJKMNPQRSTVWXYZ0123456789";
	const raw = Array.from(crypto.getRandomValues(new Uint8Array(20)), (x) => letters[x % 32]).join(
		"",
	);
	return { code: raw.replaceAll(/(.{5})(?=.)/g, "$1-"), hash: await hash(raw) };
}
const plainCode = (value: unknown) =>
	(typeof value === "string" ? value : "")
		.toUpperCase()
		.replaceAll("O", "0")
		.replaceAll(/[IL]/g, "1")
		.replaceAll(/[^0-9A-Z]/g, "");

/** Slows guessing, by network address and by account. */
async function guard(request: Request, env: Env, account?: string) {
	const now = Date.now();
	const names = [
		`ip:${request.headers.get("cf-connecting-ip") ?? "local"}`,
		...(account ? [`account:${account}`] : []),
	];
	const keys = await Promise.all(names.map(async (n) => hash(`${env.SESSION_KEY}:${n}`)));
	const counts = await env.DB.batch<{ n: number }>(
		keys.map((k) =>
			env.DB.prepare("SELECT count(*) AS n FROM login_failure WHERE ip_hash = ? AND at > ?").bind(
				k,
				now - WINDOW,
			),
		),
	);
	if (
		(counts[0]?.results[0]?.n ?? 0) >= MAX_PER_ADDRESS ||
		(counts[1]?.results[0]?.n ?? 0) >= MAX_PER_ACCOUNT
	) {
		throw new HttpError(429, "Too many tries. Wait 15 minutes, then try again.");
	}
	return async (status: number, message: string): Promise<never> => {
		await env.DB.batch([
			...keys.map((k) =>
				env.DB.prepare("INSERT INTO login_failure (ip_hash, at) VALUES (?, ?)").bind(k, now),
			),
			env.DB.prepare("DELETE FROM login_failure WHERE at < ?").bind(now - DAY),
		]);
		throw new HttpError(status, message);
	};
}

function device(request: Request): string {
	const ua = request.headers.get("user-agent") ?? "";
	const browser = /Edg\//.test(ua)
		? "Edge"
		: /OPR\//.test(ua)
			? "Opera"
			: /Firefox\//.test(ua)
				? "Firefox"
				: /Chrome\//.test(ua)
					? "Chrome"
					: /Safari\//.test(ua)
						? "Safari"
						: "Browser";
	const system = /iPhone/.test(ua)
		? "iPhone"
		: /iPad/.test(ua)
			? "iPad"
			: /Android/.test(ua)
				? "Android"
				: /Windows/.test(ua)
					? "Windows"
					: /Mac OS/.test(ua)
						? "Mac"
						: /Linux/.test(ua)
							? "Linux"
							: "unknown device";
	return `${browser} on ${system}`;
}

const cookie = (value: string, age: number) =>
	`${COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;

async function open(
	request: Request,
	env: Env,
	user: string,
	reply: object,
	status = 200,
): Promise<Response> {
	const token = random(32);
	const now = Date.now();
	await env.DB.batch([
		env.DB.prepare(
			"INSERT INTO user_session (token_hash, user_id, device, created_at, seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
		).bind(await hash(token), user, device(request), now, now, now + DAYS * DAY),
		env.DB.prepare("DELETE FROM user_session WHERE expires_at < ?").bind(now),
	]);
	return Response.json(reply, {
		status,
		headers: { "cache-control": "no-store", "set-cookie": cookie(token, DAYS * 86_400) },
	});
}

export async function session(request: Request, env: Env): Promise<Session | null> {
	const token = request.headers
		.get("cookie")
		?.split(/;\s*/)
		.find((c) => c.startsWith(`${COOKIE}=`))
		?.slice(COOKIE.length + 1);
	if (!token || !/^[0-9a-f]{64}$/.test(token)) {
		return null;
	}
	const now = Date.now();
	const row = await env.DB.prepare(
		"SELECT user_id, token_hash, seen_at FROM user_session WHERE token_hash = ? AND expires_at > ?",
	)
		.bind(await hash(token), now)
		.first<Session & { seen_at: number }>();
	if (!row) {
		return null;
	}
	if (now - row.seen_at > 3_600_000) {
		await env.DB.prepare("UPDATE user_session SET seen_at = ? WHERE token_hash = ?")
			.bind(now, row.token_hash)
			.run();
	}
	return { user_id: row.user_id, token_hash: row.token_hash };
}

export async function signup(request: Request, env: Env): Promise<Response> {
	// A missing invite code must never mean open registration.
	if (!env.SITE_PASSWORD || !env.SESSION_KEY) {
		throw new HttpError(503, "Sign-up is not set up yet.");
	}
	const b = await body(request);
	const name = text(b.name, "your name", 1, 80);
	const mail = email(b.email);
	const key = passwordKey(b.key);
	const fail = await guard(request, env);
	if (!(await same(text(b.code, "the invite code", 1, 200), env.SITE_PASSWORD))) {
		return fail(403, "That invite code is not right.");
	}
	const [password, recovery] = await Promise.all([newPassword(key), newRecovery()]);
	const id = await env.DB.prepare(
		"INSERT INTO app_user (id, email, name, password_salt, password_hash, recovery_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING RETURNING id",
	)
		.bind(crypto.randomUUID(), mail, name, password.salt, password.hash, recovery.hash, Date.now())
		.first<string>("id");
	if (!id) {
		throw new HttpError(409, "There is already an account with that email. Sign in instead.");
	}
	return open(request, env, id, { recovery: recovery.code }, 201);
}

type Secret = { id: string; password_salt: string; password_hash: string; recovery_hash: string };

export async function login(request: Request, env: Env): Promise<Response> {
	const b = await body(request);
	const mail = email(b.email);
	const key = passwordKey(b.key);
	const fail = await guard(request, env, mail);
	const user = await env.DB.prepare(
		"SELECT id, password_salt, password_hash FROM app_user WHERE email = ?",
	)
		.bind(mail)
		.first<Secret>();
	const given = await hash(`${user?.password_salt ?? "none"}:${key}`);
	if (!user || !(await same(given, user.password_hash))) {
		return fail(401, "That email and password do not match.");
	}
	return open(request, env, user.id, { ok: true });
}

export async function reset(request: Request, env: Env): Promise<Response> {
	const b = await body(request);
	const mail = email(b.email);
	const key = passwordKey(b.key);
	const fail = await guard(request, env, mail);
	const user = await env.DB.prepare("SELECT id, recovery_hash FROM app_user WHERE email = ?")
		.bind(mail)
		.first<Secret>();
	if (!user || !(await same(await hash(plainCode(b.recovery)), user.recovery_hash))) {
		return fail(401, "That email and recovery code do not match.");
	}
	const [password, recovery] = await Promise.all([newPassword(key), newRecovery()]);
	await env.DB.batch([
		env.DB.prepare(
			"UPDATE app_user SET password_salt = ?, password_hash = ?, recovery_hash = ? WHERE id = ?",
		).bind(password.salt, password.hash, recovery.hash, user.id),
		env.DB.prepare("DELETE FROM user_session WHERE user_id = ?").bind(user.id),
	]);
	return open(request, env, user.id, { recovery: recovery.code });
}

export async function logout(env: Env, s: Session | null): Promise<Response> {
	if (s) {
		await env.DB.prepare("DELETE FROM user_session WHERE token_hash = ?").bind(s.token_hash).run();
	}
	return new Response(null, {
		status: 204,
		headers: { "cache-control": "no-store", "set-cookie": cookie("", 0) },
	});
}

/** Sensitive changes ask for the password again. */
async function confirm(request: Request, env: Env, s: Session, b: JsonObject): Promise<void> {
	const key = passwordKey(b.key);
	const fail = await guard(request, env, s.user_id);
	const user = await env.DB.prepare(
		"SELECT password_salt, password_hash FROM app_user WHERE id = ?",
	)
		.bind(s.user_id)
		.first<Secret>();
	if (!user || !(await same(await hash(`${user.password_salt}:${key}`), user.password_hash))) {
		await fail(403, "Your current password is not right.");
	}
}

export async function me(env: Env, s: Session): Promise<Response> {
	const [user, sessions] = await Promise.all([
		env.DB.prepare("SELECT email, name, profile, created_at FROM app_user WHERE id = ?")
			.bind(s.user_id)
			.first<{ profile: string }>(),
		env.DB.prepare(
			"SELECT device, created_at, seen_at, token_hash = ? AS here FROM user_session WHERE user_id = ? AND expires_at > ? ORDER BY here DESC, seen_at DESC LIMIT 50",
		)
			.bind(s.token_hash, s.user_id, Date.now())
			.all(),
	]);
	if (!user) {
		throw new HttpError(401, "Sign in first.");
	}
	return Response.json({
		...user,
		profile: parse<JsonObject>(user.profile),
		sessions: sessions.results,
	});
}

const PROFILE: Record<string, number> = {
	city: 80,
	occupation: 80,
	birth_year: 4,
	experience: 40,
	focus: 80,
	about: 500,
};

export async function account(
	request: Request,
	env: Env,
	s: Session,
	action: string,
): Promise<Response> {
	const b = await body(request);
	switch (`${request.method} ${action}`) {
		case "PATCH ": {
			const name = text(b.name, "your name", 1, 80);
			const given = isObject(b.profile) ? b.profile : {};
			const profile = Object.fromEntries(
				Object.entries(PROFILE).map(([k, max]) => [
					k,
					text(given[k] ?? "", k.replace("_", " "), 0, max),
				]),
			);
			if (profile.birth_year && !/^(19|20)\d\d$/.test(profile.birth_year)) {
				throw new HttpError(422, "Enter the birth year as four digits.");
			}
			await env.DB.prepare("UPDATE app_user SET name = ?, profile = ? WHERE id = ?")
				.bind(name, JSON.stringify(profile), s.user_id)
				.run();
			return me(env, s);
		}
		case "POST credentials": {
			// The key depends on the email, so an email change always comes with a new key.
			const mail = email(b.email);
			const next = passwordKey(b.new_key);
			await confirm(request, env, s, b);
			const taken = await env.DB.prepare("SELECT 1 AS n FROM app_user WHERE email = ? AND id <> ?")
				.bind(mail, s.user_id)
				.first();
			if (taken) {
				throw new HttpError(409, "Another account uses that email.");
			}
			const password = await newPassword(next);
			await env.DB.batch([
				env.DB.prepare(
					"UPDATE app_user SET email = ?, password_salt = ?, password_hash = ? WHERE id = ?",
				).bind(mail, password.salt, password.hash, s.user_id),
				env.DB.prepare("DELETE FROM user_session WHERE user_id = ? AND token_hash <> ?").bind(
					s.user_id,
					s.token_hash,
				),
			]);
			return me(env, s);
		}
		case "POST recovery": {
			await confirm(request, env, s, b);
			const recovery = await newRecovery();
			await env.DB.prepare("UPDATE app_user SET recovery_hash = ? WHERE id = ?")
				.bind(recovery.hash, s.user_id)
				.run();
			return Response.json({ recovery: recovery.code });
		}
		case "POST signout-others":
			await env.DB.prepare("DELETE FROM user_session WHERE user_id = ? AND token_hash <> ?")
				.bind(s.user_id, s.token_hash)
				.run();
			return me(env, s);
		case "POST delete":
			await confirm(request, env, s, b);
			await env.DB.prepare("DELETE FROM app_user WHERE id = ?").bind(s.user_id).run();
			return new Response(null, { status: 204, headers: { "set-cookie": cookie("", 0) } });
		default:
			throw new HttpError(404, "No such address.");
	}
}
