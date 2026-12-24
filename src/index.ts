import { api } from "./api.ts";
import { login, logout, reset, session, signup } from "./auth.ts";
import { pollNext } from "./feeds.ts";
import { HttpError, secure } from "./http.ts";

const redirect = (location: string) =>
	new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
const DOORS = new Set(["/login", "/signup", "/forgot"]);

async function handle(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const read = request.method === "GET" || request.method === "HEAD";
	try {
		const origin = request.headers.get("origin");
		if (!read && origin !== null && origin !== url.origin) {
			throw new HttpError(403, "Requests from other sites are not allowed.");
		}
		switch (`${request.method} ${url.pathname}`) {
			case "GET /v1/health":
				return Response.json({ ok: true });
			case "POST /v1/auth/signup":
				return await signup(request, env);
			case "POST /v1/auth/login":
				return await login(request, env);
			case "POST /v1/auth/reset":
				return await reset(request, env);
			case "POST /v1/auth/logout":
				return await logout(env, await session(request, env));
			default:
		}
		if (url.pathname.startsWith("/v1/")) {
			const s = await session(request, env);
			if (!s) {
				throw new HttpError(401, "Sign in first.");
			}
			return await api(request, url, env, s);
		}
		if (!read) {
			throw new HttpError(405, "Not allowed here.");
		}
		// Page files are the same for everyone and hold nothing personal. Everything personal comes from /v1.
		if (DOORS.has(url.pathname)) {
			return (await session(request, env))
				? redirect("/")
				: await env.ASSETS.fetch(new Request(new URL("/login", url), request));
		}
		if (["/", "/index.html"].includes(url.pathname) && !(await session(request, env))) {
			return redirect("/login");
		}
		return await env.ASSETS.fetch(request);
	} catch (error) {
		if (error instanceof HttpError) {
			return Response.json({ error: error.message }, { status: error.status });
		}
		console.error(
			JSON.stringify({
				event: "error",
				path: url.pathname,
				message: error instanceof Error ? error.message : String(error),
			}),
		);
		return Response.json({ error: "Something went wrong on the server." }, { status: 500 });
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		return secure(await handle(request, env));
	},
	async scheduled(controller, env): Promise<void> {
		await pollNext(env.DB, controller.scheduledTime);
	},
} satisfies ExportedHandler<Env>;
