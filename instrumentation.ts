/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		try {
			const { migrateNotebooksToMaterials } = await import("./src/server/note-migration.ts");
			void migrateNotebooksToMaterials().catch((error) => console.error("[notes] Migration failed; existing notebooks are untouched:", error));
		}
		catch (error) { console.error("[notes] Migration could not start; existing notebooks are untouched:", error); }
		const { startCloudAgent } = await import("./src/server/cloud-agent/runner.ts");
		try { startCloudAgent(); }
		catch (error) { console.error("[cloud-agent] Startup failed; local learning is unaffected:", error); }
		const { startGraphUpdateScheduler } = await import("./src/server/graph-update-scheduler.ts");
		try { startGraphUpdateScheduler(); }
		catch (error) { console.error("[graph] Scheduler startup failed; Refresh graph still works:", error); }
	}
}
