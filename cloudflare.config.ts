import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "portfolio-optimizer",
		compatibilityDate: "2026-12-17",
		entrypoint,
		// Every request goes through the Worker, so no file is served without a login.
		assets: { runWorkerFirst: true },
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
		// Each run reads the one feed that has waited longest.
		triggers: [triggers.scheduled({ schedule: "*/3 * * * *" })],
		env: {
			ASSETS: bindings.assets(),
			DB: bindings.d1({ id: "c0de0aaf-e79a-4974-aab6-90050a4cf877", name: "portfolio-optimizer" }),
			SITE_PASSWORD: bindings.secret(),
			SESSION_KEY: bindings.secret(),
		},
	},
});
