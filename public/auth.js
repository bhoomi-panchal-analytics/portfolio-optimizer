/* Sign in, create an account, and reset a password. */
{
	const door = document.querySelector("#door");
	const field = (id, label, type, ac, more = "") => `<label class="f"><span>${label}</span><input id="${id}" name="${id}" type="${type}" autocomplete="${ac}" required ${more}></label>`;
	const email = field("email", "Email", "email", "email", 'maxlength="200"');
	const fresh = field("password", "New password, 10 characters or more", "password", "new-password", 'minlength="10"') + field("again", "New password again", "password", "new-password");
	const MODES = {
		"/login": { t: "Sign in", p: "Your portfolios are private to your account.", f: email + field("password", "Password", "password", "current-password"), b: "Sign in", url: "login",
			l: '<a href="/forgot">Forgot your password?</a><a href="/signup">Create an account</a>' },
		"/signup": { t: "Create your account", p: "Your email is only used to sign in. No email is sent.", f: field("name", "Your name", "text", "name", 'maxlength="80"') + email + fresh + field("code", "Invite code", "text", "off"), b: "Create account", url: "signup",
			l: '<a href="/login">I already have an account</a>' },
		"/forgot": { t: "Set a new password", p: "Use the recovery code you saved when you created your account.", f: email + field("recovery", "Recovery code", "text", "off") + fresh, b: "Set password", url: "reset",
			l: '<a href="/login">Back to sign in</a>' },
	};
	const m = MODES[location.pathname] || MODES["/login"];
	document.title = m.t + " · QuantEdge";
	door.innerHTML = `<p class="brand">QuantEdge</p><h1>${m.t}</h1><p>${m.p}</p><form class="form" novalidate>${m.f}<p id="e" role="alert" hidden></p><button class="b p">${m.b}</button></form><div class="links">${m.l}</div>`;
	const form = door.querySelector("form"), err = door.querySelector("#e"), button = form.querySelector("button");
	form.elements[0].focus();
	const fail = (msg, id) => { err.textContent = msg; err.hidden = false; const f = id && form.elements[id]; if (f) f.focus(); };
	const showCode = (code) => {
		document.title = "Save your recovery code · QuantEdge";
		door.innerHTML = `<p class="brand">QuantEdge</p><h1>Save your recovery code</h1><p>If you forget your password, this is the only way back in. It is shown once. Keep it somewhere safe.</p><output class="code">${code}</output><div class="row"><button class="b" id="copy">Copy</button><button class="b" id="file">Download</button></div><label class="ck"><input type="checkbox" id="kept"> I have saved it</label><button class="b p" id="on" disabled>Continue</button>`;
		const q = (s) => door.querySelector(s);
		q("#copy").onclick = async () => { try { await navigator.clipboard.writeText(code); q("#copy").textContent = "Copied"; } catch { q("#copy").textContent = "Select it and copy"; } };
		q("#file").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([`QuantEdge recovery code: ${code}\n`], { type: "text/plain" })); a.download = "quantedge-recovery-code.txt"; a.click(); };
		q("#kept").onchange = (e) => (q("#on").disabled = !e.target.checked);
		q("#on").onclick = () => (location.href = "/");
	};
	form.onsubmit = async (e) => {
		e.preventDefault(); err.hidden = true;
		const v = Object.fromEntries(new FormData(form));
		for (const i of form.elements) if (i.required && !i.value.trim()) return fail(`Fill in: ${i.closest("label").querySelector("span").textContent.split(",")[0].toLowerCase()}.`, i.name);
		if (!form.elements.email.checkValidity()) return fail("That email address does not look right.", "email");
		if ("again" in v) { const w = weakPassword(v.password, v.email); if (w) return fail(w, "password"); if (v.password != v.again) return fail("The two passwords are not the same.", "again"); }
		button.disabled = true; button.textContent = "One moment…";
		try {
			const r = await fetch("/v1/auth/" + m.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: v.name, email: v.email, code: v.code, recovery: v.recovery, key: await passwordKey(v.email, v.password) }) });
			const j = await r.json().catch(() => ({}));
			if (r.ok) return j.recovery ? showCode(j.recovery) : (location.href = "/");
			fail(j.error || "The server did not answer. Try again.");
		} catch { fail("Could not reach the server. Check your connection and try again."); }
		button.disabled = false; button.textContent = m.b;
	};
}
