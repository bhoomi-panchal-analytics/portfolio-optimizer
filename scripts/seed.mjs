// Writes seed.sql: the SIMULATED market the site uses, plus the words that link a headline to a holding.
// Load real prices the same way: one row per instrument, then change market_doc.version.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
const mod = { exports: {} };
runInThisContext(
	`(function(module){${readFileSync(new URL("../public/data.js", import.meta.url), "utf8")}\n})`,
)(mod);
const { MARKET, DATES } = mod.exports;
const q = (s) =>
	s === null || s === undefined
		? "NULL"
		: typeof s === "number"
			? String(s)
			: `'${String(s).replaceAll("'", "''")}'`;
const pack = (r) => {
	if (!r) {
		return [null, null];
	}
	const m = Math.max(1e-9, ...Array.from(r, Math.abs)),
		a = Int16Array.from(r, (v) => Math.round((v / m) * 32_767));
	return [Buffer.from(a.buffer).toString("base64"), m];
};
const out = ["DELETE FROM instrument;"];
const add = (kind, x, code, i) => {
	const { r, loc, ...meta } = x,
		[a, s] = pack(r),
		[b, t] = pack(loc);
	out.push(
		`INSERT INTO instrument VALUES (${[kind, code, i, x.n, x.cls, x.sec, JSON.stringify(meta), a, s, b, t, "simulated"].map(q).join(",")});`,
	);
};
Object.entries(MARKET.S).forEach(([k, x], i) => add("series", x, k, i));
MARKET.stocks.forEach((x, i) => add("stock", x, x.s, i));
MARKET.assets.forEach((x, i) => add("asset", x, x.s, i));
const extra = {
	USDINR: ["rupee"],
	BRENT: ["crude", "oil prices", "oil price"],
	GSEC: ["government bonds"],
	GOLD: ["gold"],
	SILVER: ["silver"],
	BTC: ["bitcoin"],
};
const skip = new Set(["titan", "lt", "sail", "itc", "eternal", ""]),
	alias = {};
for (const x of [...MARKET.stocks.filter((x) => !x.flag), ...MARKET.assets]) {
	for (const a of [x.s.toLowerCase(), x.n.split(" (")[0].toLowerCase(), ...(extra[x.s] ?? [])]) {
		if (!skip.has(a)) {
			alias[a] ??= x.s;
		}
	}
}
const docs = {
	dates: JSON.stringify(DATES),
	flow: JSON.stringify(MARKET.flow),
	alias: JSON.stringify(alias),
};
docs.version = createHash("sha256")
	.update(out.join("") + docs.dates + docs.flow)
	.digest("hex")
	.slice(0, 16);
for (const [k, v] of Object.entries(docs)) {
	out.push(
		`INSERT INTO market_doc VALUES (${q(k)},${q(v)}) ON CONFLICT (key) DO UPDATE SET body = excluded.body;`,
	);
}
writeFileSync("seed.sql", out.join("\n") + "\n");
// oxlint-disable-next-line no-console
console.log(out.length, "statements;", Object.keys(alias).length, "headline words");

// npm run seed -- <database id> [--local] also loads it, in pieces small enough for one command each.
const [db, ...flags] = process.argv.slice(2);
if (db) {
	let piece = "";
	const send = () => {
		execFileSync("npx", ["cf", "d1", "raw", db, "--sql", piece, "--quiet", ...flags], {
			stdio: ["ignore", "ignore", "inherit"],
		});
		piece = "";
	};
	for (const statement of out) {
		if (piece.length + statement.length > 90_000) {
			send();
		}
		piece += `${statement}\n`;
	}
	send();
}
