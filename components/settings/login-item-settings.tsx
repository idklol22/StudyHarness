"use client";

import { useEffect, useRef, useState } from "react";
import { SettingsRow, Toggle } from "./controls.tsx";

const LOGIN_HINT = "Start LearnHarness when you sign in to your computer.";
const LOGIN_ERROR = "Couldn’t change the login setting.";

/**
 * Native "Open at login" (T05a). The OS login item is the single source of
 * truth — Task Manager can change it externally, so there is deliberately no
 * settings.json mirror and nothing is mutated at boot. The row is invisible
 * in the browser (no preload bridge) and on Linux, like the update controls.
 */
export function LoginItemSettings() {
	const [openAtLogin, setOpenAtLogin] = useState<boolean | null>(null);
	const [failed, setFailed] = useState(false);
	const pending = useRef(false);

	useEffect(() => {
		const bridge = typeof window === "undefined" ? undefined : window.lh;
		if (!bridge?.getOpenAtLogin || bridge.platform === "linux") return;
		let live = true;
		void bridge.getOpenAtLogin().then((value) => {
			if (live) setOpenAtLogin(value === true);
		}).catch(() => {
			// A failed native read must not strand the toggle disabled: fall
			// back to the documented default (false) while surfacing the
			// error, so a later successful set can resolve and clear it.
			if (live) { setOpenAtLogin(false); setFailed(true); }
		});
		return () => { live = false; };
	}, []);

	const bridge = typeof window === "undefined" ? undefined : window.lh;
	const setBridge = bridge?.setOpenAtLogin;
	if (!bridge?.getOpenAtLogin || !setBridge || bridge.platform === "linux") return null;

	const change = (next: boolean) => {
		if (pending.current) return; // ignore mid-flight double clicks
		pending.current = true;
		void setBridge(next).then((value) => {
			setOpenAtLogin(value === true);
			setFailed(false);
		}).catch(() => {
			// Keep the previous boolean; surface one generic, non-leaking line.
			setFailed(true);
		}).finally(() => {
			pending.current = false;
		});
	};

	return (
		<SettingsRow
			label="Open at login"
			testid="row-open-at-login"
			hint={
				<>
					{LOGIN_HINT}
					{failed && <span role="status" className="block text-error">{LOGIN_ERROR}</span>}
				</>
			}
		>
			<Toggle
				checked={openAtLogin === true}
				disabled={openAtLogin === null}
				label="open at login"
				onChange={change}
			/>
		</SettingsRow>
	);
}
