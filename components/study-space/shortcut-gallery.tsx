"use client";

/**
 * 01-T158 — the searchable shortcut gallery. The cards, bindings, diagrams and
 * conflict rules all come from the ONE pure map in shortcuts.ts; this file only
 * renders it and persists rebinding overrides under `lh.studyspace.keys`.
 * Glass / Minimal follow the app-wide `html[data-glass]` switch.
 */
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
	appShortcutConflicts,
	bindingForShortcut,
	eventBinding,
	formatKeycap,
	loadShortcutOverrides,
	resetShortcutOverrides,
	saveShortcutOverrides,
	shortcutConflicts,
	SHORTCUT_GROUPS,
	STUDY_SPACE_SHORTCUTS,
	type ShortcutDiagramBox,
	type ShortcutId,
	type StudySpaceShortcutOverrides,
} from "@/src/core";
import { createShortcutRecording } from "./shortcut-capture.ts";
import styles from "./study-space.module.css";

export interface ShortcutGalleryProps {
	open: boolean;
	onClose: () => void;
	/** Clicking a card runs its action on the focused window. */
	onRun: (id: ShortcutId) => void;
}

function Diagram({ boxes }: { boxes: readonly ShortcutDiagramBox[] }) {
	return (
		<span className={styles.shortcutDiagramSide} aria-hidden="true">
			{boxes.map((b, index) => (
				<i key={index} className={styles.shortcutDiagramBox}
					style={{ left: `${b.x}%`, top: `${b.y}%`, width: `${b.w}%`, height: `${b.h}%` }} />
			))}
		</span>
	);
}

export function ShortcutGallery({ open, onClose, onRun }: ShortcutGalleryProps) {
	const [query, setQuery] = useState("");
	const [overrides, setOverrides] = useState<StudySpaceShortcutOverrides>(() => loadShortcutOverrides());
	const [listening, setListening] = useState<ShortcutId | null>(null);
	const [conflict, setConflict] = useState("");
	// FIX D — one recorder per gallery instance; unmount releases its own
	// claim instead of writing a shared module boolean that may belong to
	// another recorder.
	const recording = useMemo(() => createShortcutRecording(), []);

	useEffect(() => {
		if (!open) return;
		setOverrides(loadShortcutOverrides());
		setQuery("");
		setConflict("");
		setListening(null);
		recording.set(false);
	}, [open, recording]);

	// Never leave the shell muted if the overlay unmounts mid-recording.
	useEffect(() => () => recording.release(), [recording]);

	// Rebinding listens on the window in capture phase, so the global shortcut
	// dispatcher never fires while a new combo is being recorded.
	useEffect(() => {
		// Closing the overlay mid-recording must release the capture listener
		// AND the shared flag; otherwise every later keydown is swallowed by an
		// unmounted dialog and the whole app looks keyboard-dead.
		if (!listening || !open) return;
		// The shell's capture listener registered first; this flag makes it
		// stand down so the old chord cannot fire while we record (review 2).
		recording.set(true);
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				recording.set(false);
				setListening(null);
				setConflict("");
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const binding = eventBinding(event);
			if (!binding || binding === "escape") return;
			const clashes = [
				...shortcutConflicts(binding, listening, overrides),
				...appShortcutConflicts(binding, listening),
			];
			if (clashes.length) {
				setConflict(`Already used by ${clashes.join(", ")}. Choose another combination.`);
				recording.set(false);
				setListening(null);
				return;
			}
			const next = { ...overrides, [listening]: binding };
			saveShortcutOverrides(next);
			setOverrides(next);
			setConflict("");
			recording.set(false);
			setListening(null);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			recording.set(false);
		};
	}, [listening, open, overrides, recording]);

	// The overlay itself claims Esc; it never reaches the global abort/dismiss
	// chain (same one-Esc law as the cheat sheet).
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !listening) {
				event.preventDefault();
				event.stopPropagation();
				onClose();
			}
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [open, listening, onClose]);

	const visible = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return SHORTCUT_GROUPS.map((group) => ({
			group,
			cards: STUDY_SPACE_SHORTCUTS.filter((def) => def.group === group && (!needle
				|| `${def.label} ${def.description} ${def.id} ${bindingForShortcut(def.id, overrides)}`
					.toLowerCase().includes(needle))),
		})).filter((entry) => entry.cards.length > 0);
	}, [query, overrides]);

	if (!open) return null;

	const change = (id: ShortcutId) => {
		setConflict("");
		// Set synchronously: the shell's capture listener may see a keypress
		// before React flushes the effect that also sets this flag.
		recording.set(listening !== id);
		setListening(listening === id ? null : id);
	};
	const resetOne = (id: ShortcutId) => {
		const next = { ...overrides };
		delete next[id];
		saveShortcutOverrides(next);
		setOverrides(next);
		setConflict("");
	};
	const resetAll = () => {
		resetShortcutOverrides();
		setOverrides({});
		setConflict("");
	};
	const onSearch = (event: FormEvent<HTMLInputElement>) => setQuery(event.currentTarget.value);

	return (
		<div className={styles.shortcutOverlay} data-testid="shortcut-gallery" role="dialog" aria-modal="true"
			aria-label="Shortcuts" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
			<div className={styles.shortcutFrame}>
				<div className={styles.shortcutHeader}>
					<h2 className={styles.shortcutTitle}>Shortcuts</h2>
					<input className={styles.shortcutSearch} data-testid="shortcut-search" aria-label="Search shortcuts"
						type="search" placeholder="Search shortcuts…" value={query} onInput={onSearch} />
					<button type="button" className={styles.shortcutResetAll} data-testid="shortcut-reset-all" onClick={resetAll}>
						Reset
					</button>
					<button type="button" className={styles.shortcutClose} data-testid="shortcut-close"
						aria-label="Close shortcuts" onClick={onClose}>×</button>
				</div>
				{conflict && <p role="alert" className={styles.shortcutConflict} data-testid="shortcut-conflict">{conflict}</p>}
				<div className={styles.shortcutScroll}>
					{visible.map(({ group, cards }) => (
						<section key={group} className={styles.shortcutGroup} data-testid={`shortcut-group-${group.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
							<h3 className={styles.shortcutGroupTitle}>{group}</h3>
							<div className={styles.shortcutGrid}>
								{cards.map((def) => {
									const binding = bindingForShortcut(def.id, overrides);
									return (
										<div key={def.id} className={styles.shortcutCard} data-testid={`shortcut-card-${def.id}`}>
											<button type="button" className={styles.shortcutCardRun}
												data-testid={`shortcut-run-${def.id}`}
												title={`Run ${def.label}`}
												onClick={() => onRun(def.id)}>
												<span className={styles.shortcutKeys}>
													{binding.split("+").map((part, index) => (
														<kbd key={index} data-testid="shortcut-keycap" className={styles.shortcutKeycap}>
															{formatKeycap(part)}
														</kbd>
													))}
												</span>
												<span className={styles.shortcutLabel}>{def.label}</span>
												<span className={styles.shortcutDescription}>{def.description}</span>
												<span className={styles.shortcutDiagram} data-testid={`shortcut-diagram-${def.id}`}>
													<Diagram boxes={def.diagram.before} />
													<span className={styles.shortcutDiagramArrow} aria-hidden="true">→</span>
													<Diagram boxes={def.diagram.after} />
												</span>
											</button>
											{/* Review 3 — legacy ids read their binding from the app
											    registry; writing a gallery override was a silent no-op.
											    Point to the registry's own settings editor instead. */}
											{def.legacy ? (
												<span className={styles.shortcutLegacyHint}>Change in Settings → Keyboard</span>
											) : (
												<span className={styles.shortcutCardActions}>
													<button type="button" className={styles.shortcutChange}
														data-testid={`shortcut-change-${def.id}`}
														aria-label={`Change ${def.label} shortcut`}
														onClick={() => change(def.id)}>
														{listening === def.id ? "Press keys…" : "Change"}
													</button>
													{overrides[def.id] && (
														<button type="button" className={styles.shortcutChange}
															data-testid={`shortcut-reset-${def.id}`}
															aria-label={`Reset ${def.label} shortcut`}
															onClick={() => resetOne(def.id)}>Reset</button>
													)}
												</span>
											)}
										</div>
									);
								})}
							</div>
						</section>
					))}
					{visible.length === 0 && <p className={styles.shortcutEmpty}>No shortcuts match “{query}”.</p>}
				</div>
			</div>
		</div>
	);
}
