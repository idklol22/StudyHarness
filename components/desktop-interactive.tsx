"use client";

/** T165 perf: report real hydration to the Electron shell. The event is a
 *  private signal to preload (which owns the only IPC bridge) — it adds no
 *  member to window.lh, so the Tauri parity contract is untouched. In a
 *  browser there is no preload listener, so the dispatch is a harmless no-op. */
import { useEffect } from "react";

export function DesktopInteractive() {
	useEffect(() => {
		window.dispatchEvent(new Event("lh:interactive"));
	}, []);
	return null;
}
