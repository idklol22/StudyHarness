"use client";

/**
 * T24: the ONLY DOM-facing power wiring. Prefer the Electron bridge (a push
 * plus a snapshot for late subscribers); fall back to the Battery API in a
 * browser. No timers, polling or heavy work — subscribing is cheap, and the
 * returned function is a single unsubscribe.
 */
import { useEffect, useState } from "react";

import { resolvePowerState, type PowerState } from "@/src/core";

interface BatteryLike {
	charging: boolean;
	addEventListener?: (type: string, listener: () => void) => void;
	removeEventListener?: (type: string, listener: () => void) => void;
}
type BatteryNavigator = Navigator & { getBattery?: () => Promise<BatteryLike> };

/** Subscribe once. The initial value arrives via the bridge's snapshot or the
 *  battery's current state, so a late subscriber never stays on the default. */
export function subscribePowerState(cb: (state: PowerState) => void): () => void {
	const lh = typeof window !== "undefined" ? window.lh : undefined;

	if (lh && typeof lh.onPowerState === "function") {
		let active = true;
		let pushed = false;
		const off = lh.onPowerState((state) => { pushed = true; cb(state); });
		if (typeof lh.getPowerState === "function") {
			void lh.getPowerState().then((state) => {
				// A live event is always at least as fresh as the snapshot.
				if (active && !pushed) cb(state);
			}).catch(() => {});
		}
		return () => { active = false; off(); };
	}

	if (typeof navigator !== "undefined") {
		const nav = navigator as BatteryNavigator;
		if (typeof nav.getBattery === "function") {
			let active = true;
			let battery: BatteryLike | null = null;
			let listener: (() => void) | null = null;
			void nav.getBattery().then((b) => {
				if (!active) return;
				battery = b;
				listener = () => { if (active) cb(resolvePowerState({ battery: { charging: b.charging } })); };
				b.addEventListener?.("chargingchange", listener);
				b.addEventListener?.("levelchange", listener);
				listener();
			}).catch(() => {});
			return () => {
				active = false;
				if (battery && listener) {
					battery.removeEventListener?.("chargingchange", listener);
					battery.removeEventListener?.("levelchange", listener);
				}
			};
		}
	}

	return () => {};
}

/** React convenience wrapper: starts on full power, then follows the source. */
export function usePowerState(): PowerState {
	const [state, setState] = useState<PowerState>("power");
	useEffect(() => subscribePowerState(setState), []);
	return state;
}
