"use client";

/**
 * T167 — mirrors the reduced-motion gate onto <html data-lh-motion>.
 *
 * CSS already has the native @media (prefers-reduced-motion: reduce) variants;
 * the attribute is the app's own policy hook so a non-media caller (a test,
 * an embedded webview that reports no preference, a future settings toggle)
 * can collapse the same tokens without duplicating declarations.
 */
import { useEffect } from "react";
import { motionAttribute, resolveMotionPolicy } from "@/lib/motion";

export function MotionPolicyProvider({ children }: { children: React.ReactNode }) {
	useEffect(() => {
		const root = document.documentElement;
		const media = typeof window.matchMedia === "function"
			? window.matchMedia("(prefers-reduced-motion: reduce)")
			: null;
		const update = () => {
			root.dataset.lhMotion = motionAttribute(resolveMotionPolicy({ reducedMotion: media?.matches ?? false }));
		};
		update();
		if (!media) return;
		const onChange = () => update();
		if (typeof media.addEventListener === "function") {
			media.addEventListener("change", onChange);
			return () => media.removeEventListener("change", onChange);
		}
		// Legacy Safari/WebView2: addListener is still the only seam.
		media.addListener(onChange);
		return () => media.removeListener(onChange);
	}, []);
	return <>{children}</>;
}
