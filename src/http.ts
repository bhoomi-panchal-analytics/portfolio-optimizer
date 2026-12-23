export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

// Not "no-referrer": browsers would then send "Origin: null" with the login form.
const SECURITY: Record<string, string> = {
	"content-security-policy":
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
	"referrer-policy": "same-origin",
	"strict-transport-security": "max-age=31536000",
	"x-content-type-options": "nosniff",
	"x-robots-tag": "noindex, nofollow",
};

export function secure(response: Response): Response {
	const out = new Response(response.body, response);
	for (const [k, v] of Object.entries(SECURITY)) {
		out.headers.set(k, v);
	}
	if (!out.headers.has("cache-control") || out.headers.get("cache-control")?.startsWith("public")) {
		out.headers.set("cache-control", "private, no-cache");
	}
	return out;
}

export type Json = string | number | boolean | null | Array<Json> | JsonObject;
export type JsonObject = { [key: string]: Json };

/** Reads a JSON body without trusting Content-Length. */
export async function readJson(request: Request, limit: number): Promise<Json> {
	if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
		throw new HttpError(415, "Send JSON.");
	}
	const text = await readText(request.body, limit);
	try {
		return parse<Json>(text);
	} catch {
		throw new HttpError(400, "The body is not valid JSON.");
	}
}

export async function readText(
	body: ReadableStream<Uint8Array> | null,
	limit: number,
): Promise<string> {
	if (!body) {
		return "";
	}
	const decoder = new TextDecoder();
	const reader = body.getReader();
	let size = 0;
	let text = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			return text + decoder.decode();
		}
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			throw new HttpError(413, "That is too large.");
		}
		text += decoder.decode(value, { stream: true });
	}
}

export const isObject = (v: Json | undefined): v is JsonObject =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** For JSON this Worker wrote itself, or that a CHECK in the database has validated. */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
export const parse = <T>(s: string): T => JSON.parse(s) as T;
