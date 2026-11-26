/**
 * Today's measured-width column ladder. Pure on purpose: the same numbers
 * drive the grid template and the widget rail's width, so the rail can never
 * disagree with the column it sits in. No DOM, no React, no side effects.
 *
 * The columns have no card boxes, so they are separated by air (a 32px gap)
 * instead of borders. The calendar is 354px (5% under the original 372px).
 */

export const TODAY_GAP = 32;
export const TODAY_CALENDAR = 354;
const CALENDAR_MIN = 330;
const TASKS_MIN = 420;
const RAIL = 348;
const RAIL_MIN = 300;

export type TodayLayout = {
	mode: "three" | "two" | "one";
	calendarWidth: number;
	railWidth: number;
	gap: number;
	gridTemplateColumns: string;
	railBelow: boolean;
};

export function todayLayout(available: number): TodayLayout {
	/** A non-layout DOM (tests) can hand us NaN; treat it and ≤0 as zero. */
	const width = Number.isFinite(available) && available > 0 ? available : 0;
	const gap = TODAY_GAP;
	const full = TODAY_CALENDAR + TASKS_MIN + RAIL + 2 * gap; // 1186
	const squeezed = CALENDAR_MIN + TASKS_MIN + RAIL_MIN + 2 * gap; // 1114

	if (width >= full) {
		return {
			mode: "three",
			calendarWidth: TODAY_CALENDAR,
			railWidth: RAIL,
			gap,
			gridTemplateColumns: `${TODAY_CALENDAR}px minmax(${TASKS_MIN}px, 1fr) ${RAIL}px`,
			railBelow: false,
		};
	}

	if (width >= squeezed) {
		const railWidth = Math.min(RAIL, Math.max(RAIL_MIN, width - TODAY_CALENDAR - TASKS_MIN - 2 * gap));
		const calendarWidth = Math.min(TODAY_CALENDAR, Math.max(CALENDAR_MIN, width - railWidth - TASKS_MIN - 2 * gap));
		return {
			mode: "three",
			calendarWidth,
			railWidth,
			gap,
			gridTemplateColumns: `${calendarWidth}px minmax(${TASKS_MIN}px, 1fr) ${railWidth}px`,
			railBelow: false,
		};
	}

	if (width >= TODAY_CALENDAR + TASKS_MIN + gap) {
		return {
			mode: "two",
			calendarWidth: TODAY_CALENDAR,
			railWidth: width,
			gap,
			gridTemplateColumns: `${TODAY_CALENDAR}px minmax(${TASKS_MIN}px, 1fr)`,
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
