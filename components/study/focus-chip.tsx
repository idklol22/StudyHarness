"use client";

/** T185: the chat's study-focus chip. Click cycles Include reference -> Syllabus only -> Everything; the choice is
 *  saved on the chat's placement. A spoken instruction ("just teach me my syllabus") is parsed on each user message,
 *  applied, and confirmed in one line. No spinners: the chip changes at once and saves quietly. */
import { useEffect, useState } from "react";
import type { ChatPlacement } from "@/src/core";
import { focusConfirmation, focusLabel, nextFocus, parseFocus, readFocus, type StudyFocus } from "@/src/core/study/chat-filter";

export const STUDY_MESSAGE_EVENT = "lh-study-message";

/** Pure: the focus after a user message, with its one-line confirmation; null when the message says nothing about it. */
export function spokenFocus(text: string): { focus: StudyFocus; confirmation: string } | null {
	const focus = parseFocus(text);
	return focus ? { focus, confirmation: focusConfirmation(focus) } : null;
}

export function FocusChip({ chatId, placement, className = "" }: { chatId: string; placement: ChatPlacement; className?: string }) {
	const [focus, setFocus] = useState<StudyFocus>(readFocus(placement.focus));
	const [said, setSaid] = useState("");
	const save = (next: StudyFocus) => {
		setFocus(next);
		void fetch(`/api/chats/${encodeURIComponent(chatId)}/placement`, {
			method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ placement: { ...placement, focus: next } }),
		}).catch(() => { /* the chip already shows the choice; the next message re-sends it */ });
	};
	useEffect(() => {
		const onMessage = (event: Event) => {
			const detail = (event as CustomEvent<{ chatId?: string; text?: string }>).detail;
			if (detail?.chatId !== chatId) return;
			const spoken = spokenFocus(String(detail.text ?? ""));
			if (!spoken) return;
			setFocus(spoken.focus); setSaid(spoken.confirmation);
		};
		window.addEventListener(STUDY_MESSAGE_EVENT, onMessage);
		return () => window.removeEventListener(STUDY_MESSAGE_EVENT, onMessage);
	}, [chatId]);
	return (
		<span className={`inline-flex min-w-0 items-center gap-2 ${className}`}>
			<button type="button" data-testid="chat-focus-chip" data-mode={focus.mode} title="Which of your material this chat may use. Click to change."
				onClick={() => { setSaid(""); save(nextFocus(focus)); }}
				className="mb-2 inline-flex h-7 max-w-full items-center rounded-md border border-border/60 bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
				<span className="truncate">{focusLabel(focus)}</span>
			</button>
			{said && <span data-testid="chat-focus-confirmation" role="status" className="mb-2 truncate text-[11px] text-muted-foreground">{said}</span>}
		</span>
	);
}
