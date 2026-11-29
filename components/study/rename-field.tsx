"use client";

/** The subject/topic title's inline rename input. Blur commits a real edit;
 *  Escape cancels. One field for both pages so their behaviour cannot drift. */
import { useRef, useState } from "react";

/**
 * A blank or unchanged draft closes the field without an action. The `committed`
 * flag guards against a blur fired by the submit itself (or by Escape) sending
 * the same rename twice.
 */
export function renameDecision(current: string, draft: string, committed: boolean): string | null {
	const name = draft.trim();
	return committed || !name || name === current ? null : name;
}

export function RenameField({ title, onCommit, onCancel }: {
	title: string
	onCommit: (name: string) => void
	onCancel: () => void
}) {
	const [draft, setDraft] = useState(title);
	const committed = useRef(false);
	const finish = () => {
		const name = renameDecision(title, draft, committed.current);
		if (name) { committed.current = true; onCommit(name); }
		else onCancel();
	};
	return (
		<form onSubmit={(event) => { event.preventDefault(); finish(); }}>
			<input
				autoFocus
				value={draft}
				maxLength={120}
				aria-label="Name"
				onChange={(event) => setDraft(event.target.value)}
				onBlur={finish}
				onKeyDown={(event) => { if (event.key === "Escape") { committed.current = true; onCancel(); } }}
				className="w-full bg-transparent font-title text-xl tracking-tight outline-none"
			/>
		</form>
	);
}
