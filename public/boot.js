/* Hosted site: loads the market, your working state and saved versions from the API, then starts the app. */
(async () => {
	const api = async (method, path, body, keepalive) => {
		const r = await fetch("/v1/" + path, {
			method, keepalive,
			headers: body ? { "content-type": "application/json" } : {},
			body: body && JSON.stringify(body),
		});
		if (r.status == 401) { location.href = "/login"; return new Promise(() => {}); }
		if (r.status == 204) return null;
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw Object.assign(new Error(j.error || `The server answered ${r.status}.`), { status: r.status });
		return j;
	};
	const unpack = (b64, scale) => {
		const s = atob(b64), n = s.length >> 1, out = new Float64Array(n);
		for (let i = 0; i < n; i++) out[i] = (((s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8)) << 16) >> 16) / 32767 * scale;
		return out;
	};
	const when = (t) => new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
	const saved = (v) => ({ id: v.id, no: v.version_no, name: v.name, w: v.w, lo: v.lo, hi: v.hi, at: when(v.created_at) });
	const say = (m) => (typeof toast == "function" ? toast(m) : alert(m));

	const start = async () => {
		const [m, st, versions] = await Promise.all([api("GET", "market"), api("GET", "state"), api("GET", "versions")]);
		const market = { S: {}, stocks: [], assets: [], flow: m.flow, dates: m.dates };
		for (const x of m.instruments) {
			const o = { ...x.meta, r: unpack(x.r, x.rs) };
			if (x.kind == "series") market.S[x.code] = o;
			else { o.loc = x.l ? unpack(x.l, x.ls) : null; market[x.kind == "stock" ? "stocks" : "assets"].push(o); }
		}
		let rev = st.rev, timer = 0, next = null, sent = JSON.stringify(st.state), busy = false, warned = false, stopped = false;
		/* headlines, saved versions and unsaved edits each live elsewhere, so they are left out */
		const strip = ({ saved, ...S }) => ({ ...S, hl: { auto: S.hl.auto } });
		const flush = async (leaving) => {
			clearTimeout(timer); timer = 0;
			if (busy || !next || stopped) return;
			const body = next; next = null;
			if (body == sent) return;
			busy = true;
			try {
				const b = { rev, state: JSON.parse(body) };
				/* browsers refuse keepalive bodies over 64 KB */
				rev = (await api("PUT", "state", b, leaving === true && body.length < 6e4)).rev; sent = body; warned = false;
			} catch (e) {
				if (e.status == 409) { stopped = true; say("This was changed in another tab or device. Reload to get the latest."); }
				else { next ??= body; if (!warned) say("Not saved yet. " + e.message + " Trying again."); warned = true; if (e.status != 413 && e.status != 422) timer = setTimeout(flush, 15000); }
			}
			busy = false;
			if (next && !timer && !warned && !stopped) timer = setTimeout(flush, 1200);
		};
		globalThis.QE = {
			api, market, state: st.state, saved: versions.map(saved),
			push(S) { if (stopped) return; const b = JSON.stringify(strip(S)); if (b == sent && !busy) { next = null; return; } next = b; if (!timer) timer = setTimeout(flush, 1500); },
			async saveVersion(p) { try { return saved(await api("POST", "versions", { name: p.name, w: Object.fromEntries(Object.entries(p.w).map(([k, v]) => [k, +v || 0])), lo: num0(p.lo), hi: num0(p.hi) })); } catch (e) { say("Not saved. " + e.message); return null; } },
			async dropVersion(id) { try { await api("DELETE", "versions/" + id); return true; } catch (e) { if (e.status == 404) return true; say("Not deleted. " + e.message); return false; } },
		};
		addEventListener("visibilitychange", () => { if (document.visibilityState == "hidden") flush(true); });
		for (const f of ["data", "engine", "arch", "ui", "views"])
			await new Promise((ok, no) => { const s = document.createElement("script"); s.src = f + ".js"; s.onload = ok; s.onerror = () => no(new Error("A file did not load.")); document.body.append(s); });
		const out = document.createElement("form");
		out.method = "post"; out.action = "/logout"; out.className = "out"; out.innerHTML = "<button>Sign out</button>";
		out.onsubmit = () => { try { localStorage.removeItem("quantedge1"); } catch {} };
		document.querySelector("#top").append(out);
	};
	const num0 = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== "" && v != null && isFinite(v)).map(([k, v]) => [k, +v]));
	try { await start(); } catch (e) {
		const m = document.querySelector("#main"); m.innerHTML = "<h1>The site did not load</h1><p></p><button class='b p'>Try again</button>";
		m.querySelector("p").textContent = e.message; m.querySelector("button").onclick = () => location.reload();
	}
})();
