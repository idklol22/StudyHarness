"use client";

/**
 * 01-T169 review fix 5 — deterministic redirects on a static host.
 *
 * Next's router.replace needs RSC/prefetch responses that an app:// static
 * host cannot synthesize. In the export we use window.location.replace, so a
 * redirect is always a full document load served by CA's rewrite rule. The
 * normal dev/server build keeps router.replace unchanged.
 */
import { useCallback } from "react";
import { useRouter } from "next/navigation";

const STATIC = process.env.LH_STATIC_EXPORT === "1";

export function useReplaceRoute(): (href: string) => void {
	const router = useRouter();
	return useCallback((href: string) => {
		if (STATIC && typeof window !== "undefined") window.location.replace(href);
		else router.replace(href);
	}, [router]);
}
