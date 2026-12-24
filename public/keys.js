/* Turns a password into the key the server knows. The password itself never leaves this page. */
const passwordKey = async (email, password) => {
	const enc = new TextEncoder();
	const base = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: enc.encode("quantedge:" + email.trim().toLowerCase()) }, base, 256);
	return Array.from(new Uint8Array(bits), (x) => x.toString(16).padStart(2, "0")).join("");
};
const weakPassword = (p, email) => p.length < 10 ? "Use at least 10 characters." : new Set(p).size < 5 ? "Use a wider mix of characters." : p.toLowerCase().includes(email.trim().toLowerCase().split("@")[0]) && email.split("@")[0].length > 3 ? "Do not put your email name in the password." : "";
