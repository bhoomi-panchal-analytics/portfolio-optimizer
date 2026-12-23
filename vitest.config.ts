import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: { SITE_PASSWORD: "test-password", SESSION_KEY: "test-key" },
				assets: { directory: "./public", binding: "ASSETS" },
			},
		}),
	],
});
