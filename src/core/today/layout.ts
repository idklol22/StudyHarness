/**
 * T70 — Today's measured-width column ladder. Pure on purpose: the same
 * numbers drive the grid template and the widget rail's width, so the rail can
 * never disagree with the column it sits in. No DOM, no React, no side effects.
 */

export type TodayLayout = {
	mode: "three" | "two" | "one";
	calendarWidth: number;
	railWidth: number;
	gap: 16;
	gridTemplateColumns: string;
	railBelow: boolean;
};

export function todayLayout(available: number): TodayLayout {
	/** A non-layout DOM (tests) can hand us NaN; treat it and ≤0 as zero. */
	const width = Number.isFinite(available) && available > 0 ? available : 0;
	const gap: 16 = 16;

	if (width >= 1172) {
		return {
			mode: "three",
			calendarWidth: 372,
			railWidth: 348,
			gap,
			gridTemplateColumns: "372px minmax(420px, 1fr) 348px",
			railBelow: false,
		};
	}

	if (width >= 1092) {
		const railWidth = Math.min(348, Math.max(300, width - 824));
		const calendarWidth = Math.min(372, Math.max(340, width - railWidth - 420 - 2 * gap));
		return {
			mode: "three",
			calendarWidth,
			railWidth,
			gap,
			gridTemplateColumns: `${calendarWidth}px minmax(420px, 1fr) ${railWidth}px`,
			railBelow: false,
		};
	}

	if (width >= 808) {
		return {
			mode: "two",
			calendarWidth: 372,
			railWidth: width,
			gap,
			gridTemplateColumns: "372px minmax(420px, 1fr)",
			railBelow: true,
		};
	}

	return {
		mode: "one",
		calendarWidth: 0,
		railWidth: width,
		gap,
		gridTemplateColumns: "minmax(0, 1fr)",
		railBelow: true,
	};
}
