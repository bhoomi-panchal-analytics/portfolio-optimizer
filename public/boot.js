/* Loads the market, your account and your portfolios from the API, then starts the app. */
(async () => {
	const $one = (s) => document.querySelector(s);
	const api = async (method, path, body, keepalive) => {
		let r;
		try {
			r = await fetch("/v1/" + path, { method, keepalive, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) });
		} catch { throw new Error("Could not reach the server."); }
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
	const version = (v) => ({ id: v.id, no: v.version_no, w: v.w, lo: v.lo, hi: v.hi, at: when(v.created_at) });
	const say = (m) => toast(m);

	const start = async () => {
		const [m, me, st, list] = await Promise.all([api("GET", "market"), api("GET", "me"), api("GET", "state"), api("GET", "portfolios")]);
		const market = { S: {}, stocks: [], assets: [], flow: m.flow, dates: m.dates };
		for (const x of m.instruments) {
			const o = { ...x.meta, r: unpack(x.r, x.rs) };
			if (x.kind == "series") market.S[x.code] = o;
			else { o.loc = x.l ? unpack(x.l, x.ls) : null; market[x.kind == "stock" ? "stocks" : "assets"].push(o); }
		}
		let off = false;
		const savers = new Map();
		const show = () => {
			const all = [...savers.values()];
			QE.status = all.some((s) => s.bad) ? "Not saved" : all.some((s) => s.next || s.busy) ? "Saving…" : "All changes saved";
			const e = $one("#sv"); if (e) e.textContent = QE.status;
		};
		/* One saver for page settings and one for each portfolio. Each waits a moment, then sends only the latest. */
		const saver = (rev, sent, send) => {
			const s = { next: null, busy: false, bad: false };
			let timer = 0, stopped = false;
			s.flush = async (leaving) => {
				clearTimeout(timer); timer = 0;
				if (s.busy || !s.next || stopped || off) return;
				const body = s.next; s.next = null; s.busy = true; show();
				try {
					/* browsers refuse keepalive bodies over 64 KB */
					rev = (await send(rev, JSON.parse(body), leaving === true && body.length < 6e4)).rev; sent = body; s.bad = false;
				} catch (e) {
					if (e.status == 409 || e.status == 404) { stopped = s.bad = true; say(e.status == 409 ? "This was changed in another tab or device. Reload to get the latest." : "This portfolio was deleted in another tab. Reload."); }
					else {
						s.next ??= body; if (!s.bad) say("Not saved yet. " + e.message); s.bad = true;
						/* a rejected value waits for your next edit; anything else is tried again */
						if (!(e.status >= 400 && e.status < 500 && e.status != 429)) timer = setTimeout(s.flush, 15000);
					}
				}
				s.busy = false; show();
				if (s.next && !timer && !s.bad && !stopped) timer = setTimeout(s.flush, 1000);
			};
			s.push = (value) => {
				if (stopped) return;
				const b = JSON.stringify(value);
				if (b == sent && !s.busy) { s.next = null; s.bad = false; } else if (b != s.next) { s.next = b; if (!timer || s.bad) { clearTimeout(timer); timer = setTimeout(s.flush, 1200); } }
				show();
			};
			return s;
		};
		const track = (p) => savers.set(p.id, saver(p.rev, JSON.stringify({ name: p.name, doc: p.doc }), (rev, v, k) => api("PUT", "portfolios/" + p.id, { rev, ...v }, k)));
		globalThis.QE = {
			api, market, me, state: st.state, portfolios: list, status: "All changes saved",
			push(S) {
				if (off) return;
				savers.get("").push({ per: S.per, pper: S.pper, bench: S.bench, mixeq: S.mixeq, bcls: S.bcls, hcat: S.hcat, hl: { auto: S.hl.auto }, pick: S.pick, src: S.src, stock: S.stock, news: S.news, flt: S.flt, hero: S.hero, cur: S.cur, asel: S.asel, risk: S.risk, riskset: S.riskset, opt: S.opt, game: S.game, calc: S.calc, shk: S.shk, pid: S.pid });
				const p = S.pid && list.find((x) => x.id == S.pid);
				if (!p || S.pf.id != S.pid) return;
				const { w, lo, hi, pos, info } = S.pf, doc = JSON.parse(JSON.stringify({ info, w, lo, hi, pos, settings: { o: S.o, views: S.views, plan: S.plan, csv: S.csv } }));
				if (JSON.stringify(doc) != JSON.stringify(p.doc) || p.name != S.pf.name) { p.name = S.pf.name; p.doc = doc; p.updated_at = Date.now(); savers.get(p.id).push({ name: p.name, doc }); }
			},
			async create(name, doc) { const p = await api("POST", "portfolios", { name, doc }); list.push(p); track(p); return p; },
			async remove(id) { try { await api("DELETE", "portfolios/" + id); } catch (e) { if (e.status != 404) throw e; } list.splice(list.findIndex((p) => p.id == id), 1); savers.delete(id); },
			async versions(id) { try { return (await api("GET", `portfolios/${id}/versions`)).map(version); } catch { return []; } },
			async saveVersion(id, { w, lo, hi }) { try { return version(await api("POST", `portfolios/${id}/versions`, { w, lo, hi })); } catch (e) { say("Not saved. " + e.message); return null; } },
			async dropVersion(id, v) { try { await api("DELETE", `portfolios/${id}/versions/${v}`); return true; } catch (e) { if (e.status == 404) return true; say("Not deleted. " + e.message); return false; } },
			setMe(v) { QE.me = v; badge(); },
			stop() { off = true; },
			async signout() {
				await Promise.all([...savers.values()].map((s) => s.flush()));
				off = true;
				try { await api("POST", "auth/logout", {}); location.href = "/login"; } catch (e) { off = false; say("Not signed out. " + e.message); }
			},
		};
		const badge = () => { $one(".me").textContent = QE.me.name.trim().split(/\s+/).map((w) => [...w][0]).slice(0, 2).join("").toUpperCase(); };
		savers.set("", saver(st.rev, JSON.stringify(st.state), (rev, state, k) => api("PUT", "state", { rev, state }, k)));
		list.forEach(track);
		addEventListener("visibilitychange", () => { if (document.visibilityState == "hidden") for (const s of savers.values()) s.flush(true); });
		for (const f of ["data", "engine", "arch", "keys", "ui", "views"])
			await new Promise((ok, no) => { const s = document.createElement("script"); s.src = f + ".js"; s.onload = ok; s.onerror = () => no(new Error("A file did not load.")); document.body.append(s); });
		badge();
	};
	try { await start(); } catch (e) {
		const m = $one("#main"); m.innerHTML = "<h1>The site did not load</h1><p></p><button class='b p'>Try again</button>";
		m.querySelector("p").textContent = e.message; m.querySelector("button").onclick = () => location.reload();
	}
})();
