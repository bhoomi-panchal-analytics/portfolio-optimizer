import { api } from "./api.ts";
import { login, loginPage, logout, signedIn } from "./auth.ts";
import { pollNext } from "./feeds.ts";
import { HttpError, secure } from "./http.ts";

async function handle(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const read = request.method === "GET" || request.method === "HEAD";
	const isApi = url.pathname.startsWith("/v1/");
	try {
		const origin = request.headers.get("origin");
		if (!read && origin !== null && origin !== url.origin) {
			throw new HttpError(403, "Requests from other sites are not allowed.");
		}
		if (url.pathname === "/v1/health") {
			return Response.json({ ok: true });
		}
		if (url.pathname === "/login" && request.method === "POST") {
			return await login(request, env);
		}
		if (!(await signedIn(request, env))) {
			if (isApi) {
				throw new HttpError(401, "Sign in first.");
			}
			if (url.pathname === "/login") {
				return loginPage();
			}
			return new Response(null, {
				status: 303,
				headers: { location: "/login", "cache-control": "no-store" },
			});
		}
		if (url.pathname === "/login") {
			return new Response(null, { status: 303, headers: { location: "/" } });
		}
		if (url.pathname === "/logout" && request.method === "POST") {
			return logout();
		}
		if (isApi) {
			return await api(request, url, env);
		}
		if (!read) {
			throw new HttpError(405, "Not allowed here.");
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
