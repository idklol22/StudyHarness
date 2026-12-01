"use client";

/** T184: the subject's optional instructor name, shown under the title; click to add/edit inline.
 *  Enter or blur commits a real change, Escape cancels. No loading state: the value saves quietly. */
import { useRef, useState } from "react";

/** Null when nothing changed (no request); "" clears the instructor. */
export function instructorDecision(current: string, draft: string, committed: boolean): string | null {
	const next = draft.replace(/\s+/g, " ").trim();
	return committed || next === current.trim() ? null : next;
}

export function InstructorField({ value = "", onCommit }: { value?: string; onCommit: (instructor: string) => void }) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(value);
	const committed = useRef(false);
	const finish = () => {
		const next = instructorDecision(value, draft, committed.current);
		committed.current = true;
		setEditing(false);
		if (next !== null) onCommit(next);
	};
	if (!editing) {
		return (
			<button
				type="button"
				data-testid="instructor-display"
				onClick={() => { committed.current = false; setDraft(value); setEditing(true); }}
				title={value ? "Edit instructor" : "Add instructor"}
				className="block max-w-full truncate rounded px-1.5 -mx-1.5 text-left text-xs text-muted-foreground hover:bg-accent"
			>
				{value ? `Instructor: ${value}` : "Add instructor"}
			</button>
		);
	}
	return (
		<form onSubmit={(e) => { e.preventDefault(); finish(); }}>
			<input
				autoFocus
				value={draft}
				maxLength={120}
				aria-label="Instructor"
				data-testid="instructor-input"
				placeholder="Instructor name"
				onChange={(e) => setDraft(e.target.value)}
				onBlur={finish}
				onKeyDown={(e) => { if (e.key === "Escape") { committed.current = true; setEditing(false); } }}
				className="w-full bg-transparent text-xs outline-none"
			/>
		</form>
	);
}
