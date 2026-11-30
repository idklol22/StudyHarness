"use client";

/**
 * Tauri bootstrap. The bridge must exist BEFORE any component effect runs
 * (SidebarProvider reads window.lh on mount), so it is installed at module
 * evaluation time — the client bundle is loaded before hydration. The guard
 * keeps server-side module evaluation inert, and `installTauriBridge` itself
 * checks `window.__TAURI_INTERNALS__`, so plain-browser builds never get a
 * `window.lh` at all.
 *
 * Subscriptions stay owned by the Next server: the same web transports the
 * browser uses are exposed as the `chatgpt`/`subscriptions` stubs (with
 * `subscriptionTransport: "web"` set by the factory), so no duplicate native
 * SDK work is introduced by the port.
 */
import { createWebChatGPTBridge, createWebNativeBridge } from "@/components/settings/subscription-client";
import { LH_COMMANDS, createTauriNotifyHub, installTauriBridge, resolveBrowserAction, type TauriInvoke } from "@/lib/tauri-bridge";

if (typeof window !== "undefined") {
	// The web transports must not get a null hub: their onChange feeds the
	// sidebar badge and the connection views. This module-level hub is also
	// fed by the bridge's native change listeners and the app's SSE channel.
	const hub = createTauriNotifyHub();
	installTauriBridge(window, {
		chatgpt: createWebChatGPTBridge(hub),
		subscriptions: createWebNativeBridge(hub),
		openSubscriptionBrowser: async (action) => {
			const url = resolveBrowserAction(action, window.location.origin);
			if (!url) throw new Error("Invalid sign-in action.");
			const invoke = window.__TAURI_INTERNALS__?.invoke as TauriInvoke | undefined;
			if (invoke) {
				try {
					// T1's native command owns the OS-browser opener and its
					// own strict action validation; it also carries the app
					// origin that a bare webview URL would not know about.
					await invoke(LH_COMMANDS.openSubscriptionBrowser, { action });
					return;
				} catch {
					// Command/capability absent — fall through to the shell plugin.
				}
				try {
					await invoke("plugin:shell|open", { path: url });
					return;
				} catch {
					// Capability/plugin absent — fall through to the webview.
				}
			}
			if (!window.open(url, "_blank", "noopener")) {
				throw new Error("Allow a sign-in tab to open, then try again.");
			}
		},
	});
}

/** Zero-render mount point: the side effect above happens at module load,
 *  this component only guarantees the module joins the client graph. */
export function TauriBridgeBootstrap() {
	return null;
}
