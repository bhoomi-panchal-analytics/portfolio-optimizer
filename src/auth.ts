import { HttpError, readText } from "./http.ts";

const COOKIE = "__Host-session";
const DAYS = 30;
const WINDOW = 15 * 60_000;
const MAX_PER_ADDRESS = 8;
const encoder = new TextEncoder();

// The password is part of the key, so changing it signs everyone out.
const signingKey = (env: Env) =>
	crypto.subtle.importKey(
		"raw",
		encoder.encode(`${env.SESSION_KEY}\n${env.SITE_PASSWORD}`),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);

const hex = (b: ArrayBuffer) =>
	Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const digest = (s: string) => crypto.subtle.digest("SHA-256", encoder.encode(s));

export async function signedIn(request: Request, env: Env): Promise<boolean> {
	const token = request.headers
		.get("cookie")
		?.split(/;\s*/)
		.find((c) => c.startsWith(`${COOKIE}=`))
		?.slice(COOKIE.length + 1);
	const match = token && /^(\d{13})\.([0-9a-f]{64})$/.exec(token);
	if (!match) {
		return false;
	}
	const [, expires = "", signature = ""] = match;
	if (Number(expires) < Date.now()) {
		return false;
	}
	const bytes = Uint8Array.from(signature.match(/../g) ?? [], (x) => Number.parseInt(x, 16));
	return crypto.subtle.verify("HMAC", await signingKey(env), bytes, encoder.encode(expires));
}

export async function login(request: Request, env: Env): Promise<Response> {
	// An unset password must never mean an open door.
	if (!env.SITE_PASSWORD || !env.SESSION_KEY) {
		throw new HttpError(503, "The site password is not set up yet.");
	}
	const now = Date.now();
	const ip = request.headers.get("cf-connecting-ip") ?? "local";
	const who = hex(await digest(`${env.SESSION_KEY}:${ip}`));
	const failures = await env.DB.prepare(
		"SELECT count(*) AS n FROM login_failure WHERE ip_hash = ? AND at > ?",
	)
		.bind(who, now - WINDOW)
		.first<number>("n");
	if ((failures ?? 0) >= MAX_PER_ADDRESS) {
		return loginPage("Too many tries. Wait 15 minutes, then try again.", 429);
	}

	const form = new URLSearchParams(await readText(request.body, 2000));
	// Compare digests, so the time taken says nothing about the password.
	const [given, wanted] = await Promise.all([
		digest((form.get("password") ?? "").trim()),
		digest(env.SITE_PASSWORD),
	]);
	if (!crypto.subtle.timingSafeEqual(given, wanted)) {
		await env.DB.batch([
			env.DB.prepare("INSERT INTO login_failure (ip_hash, at) VALUES (?, ?)").bind(who, now),
			env.DB.prepare("DELETE FROM login_failure WHERE at < ?").bind(now - 864e5),
		]);
		return loginPage("That password is not right. Try again.", 401);
	}
	const expires = String(now + DAYS * 864e5);
	const signature = hex(
		await crypto.subtle.sign("HMAC", await signingKey(env), encoder.encode(expires)),
	);
	return new Response(null, {
		status: 303,
		headers: {
			location: "/",
			"cache-control": "no-store",
			"set-cookie": `${COOKIE}=${expires}.${signature}; Path=/; Max-Age=${DAYS * 86_400}; HttpOnly; Secure; SameSite=Lax`,
		},
	});
}

export const logout = () =>
	new Response(null, {
		status: 303,
		headers: {
			location: "/login",
			"cache-control": "no-store",
			"set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
		},
	});

export function loginPage(message = "", status = 200): Response {
	const page = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to QuantEdge</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700&display=swap">
<style>
:root{color-scheme:light dark;--bg:#f5f8fb;--ink:#16202b;--mute:#4d5f72;--slab:#c7d4e1;--line:#7489a0;--hot:#7a2fd6;--hotink:#fff;--bad:#a3262f}
@media(prefers-color-scheme:dark){:root{--bg:#141c26;--ink:#e8eef5;--mute:#a3b4c6;--slab:#22303f;--line:#7289a1;--hot:#b58cff;--hotink:#170b2b;--bad:#ff9aa0}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--slab);color:var(--ink);font:17px/1.5 "Hanken Grotesk",system-ui,sans-serif}
main{width:min(420px,100%);background:var(--bg);padding:36px 32px}
h1{font-size:34px;line-height:1.1;letter-spacing:-.02em;margin:0 0 8px}p{margin:0 0 24px;color:var(--mute)}
label{display:block;font-weight:600;margin-bottom:6px}input{width:100%;font:inherit;padding:12px;border:1px solid var(--line);background:transparent;color:inherit}
button{margin-top:16px;width:100%;font:inherit;font-weight:600;padding:12px;border:0;background:var(--hot);color:var(--hotink);cursor:pointer}
input:focus-visible,button:focus-visible{outline:3px solid var(--hot);outline-offset:2px}#e{color:var(--bad);font-weight:600;margin:12px 0 0}
</style></head><body><main><h1>QuantEdge</h1><p>Enter the site password to open your portfolios.</p>
<form method="post" action="/login"><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required autofocus${message ? ' aria-describedby="e" aria-invalid="true"' : ""}>${message ? `<p id="e" role="alert">${message}</p>` : ""}<button>Sign in</button></form></main></body></html>`;
	return new Response(page, {
		status,
		headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
	});
}
