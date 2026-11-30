"use client";

/**
 * T185: batch upload sheet. One shared form (role, source label, year, kind, note) with optional per-file overrides;
 * files upload in parallel with inline per-row progress (no blocking spinner); afterwards the per-file digest
 * proposals are sent once to `suggest-batch` so suggestions are deduped per batch.
 */
import { useRef, useState } from "react";
import type { Library } from "@/src/core";
import { MATERIAL_KINDS, type MaterialKind, type MaterialRole } from "@/src/core/study/material-role";

export interface RowTags { role?: MaterialRole; sourceLabel?: string; year?: string; kind?: MaterialKind | ""; note?: string }
type RowState = "waiting" | "uploading" | "done" | "error";
interface Row { file: File; state: RowState; pct: number; error?: string; overrides: RowTags; materialId?: string }

const ACCEPT = /\.(pdf|md|markdown|txt)$/i;
export const acceptable = (list: ArrayLike<File>): File[] => Array.from(list).filter((f) => ACCEPT.test(f.name) || f.type === "application/pdf");
const field = "h-8 rounded-md border border-border bg-transparent px-2 text-[13px] outline-none focus:border-ring";

/** The multipart fields for one file: shared form, then the per-file overrides on top. */
export function formFor(subjectId: string, batchId: string, shared: RowTags, over: RowTags, file: File): FormData {
	const body = new FormData();
	const t = { ...shared, ...Object.fromEntries(Object.entries(over).filter(([, v]) => v !== undefined && v !== "")) } as RowTags;
	body.set("subjectId", subjectId);
	body.set("batchId", batchId);
	body.set("role", t.role ?? "core");
	if (t.sourceLabel?.trim()) body.set("sourceLabel", t.sourceLabel.trim());
	if (t.year?.trim()) body.set("year", t.year.trim());
	if (t.kind) body.set("kind", t.kind);
	if (t.note?.trim()) body.set("note", t.note.trim());
	body.append("files", file, file.name);
	return body;
}

interface UploadReply { library?: Library; error?: string; materials?: Array<{ material: { id: string } }>; errors?: Array<{ error: string }> }
function send(body: FormData, onPct: (n: number) => void): Promise<UploadReply> {
	return new Promise((resolve) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", "/api/study/materials");
		xhr.upload.onprogress = (e) => { if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100)); };
		xhr.onload = () => { try { resolve(JSON.parse(xhr.responseText) as UploadReply); } catch { resolve({ error: "Could not upload." }); } };
		xhr.onerror = () => resolve({ error: "Could not upload." });
		xhr.send(body);
	});
}

export function TagFields({ value, onChange, compact }: { value: RowTags; onChange: (v: RowTags) => void; compact?: boolean }) {
	const set = (p: RowTags) => onChange({ ...value, ...p });
	return (
		<div className="flex flex-wrap items-center gap-2">
			<select aria-label="Role" className={field} value={value.role ?? (compact ? "" : "core")} onChange={(e) => set({ role: (e.target.value || undefined) as MaterialRole | undefined })}>
				{compact && <option value="">Same as batch</option>}
				<option value="core">Core (my course)</option>
				<option value="reference">Reference</option>
			</select>
			<input aria-label="Source label" className={`${field} w-36`} placeholder="Source (e.g. Past year)" value={value.sourceLabel ?? ""} onChange={(e) => set({ sourceLabel: e.target.value })} />
			<input aria-label="Year" className={`${field} w-20`} inputMode="numeric" placeholder="Year" value={value.year ?? ""} onChange={(e) => set({ year: e.target.value })} />
			<select aria-label="Kind" className={field} value={value.kind ?? ""} onChange={(e) => set({ kind: e.target.value as MaterialKind | "" })}>
				<option value="">{compact ? "Kind: same" : "Kind"}</option>
				{MATERIAL_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
			</select>
			<input aria-label="Note" className={`${field} min-w-40 flex-1`} placeholder="Note (optional)" value={value.note ?? ""} onChange={(e) => set({ note: e.target.value })} />
		</div>
	);
}

export function BatchUploadSheet({ subjectId, files, onClose, onLibrary }: { subjectId: string; files: File[]; onClose: () => void; onLibrary: (lib: Library) => void }) {
	const [rows, setRows] = useState<Row[]>(() => files.map((file) => ({ file, state: "waiting", pct: 0, overrides: {} })));
	const [shared, setShared] = useState<RowTags>({ role: "core" });
	const [open, setOpen] = useState<number | null>(null);
	const [started, setStarted] = useState(false);
	const [note, setNote] = useState("");
	const pick = useRef<HTMLInputElement>(null);
	const folder = useRef<HTMLInputElement>(null);
	const patch = (i: number, p: Partial<Row>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...p } : r)));
	const add = (list: FileList | null) => { const more = acceptable(list ?? []); if (more.length) setRows((all) => [...all, ...more.map((file) => ({ file, state: "waiting" as RowState, pct: 0, overrides: {} }))]); };

	const start = async () => {
		setStarted(true);
		const batchId = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
		let latest: Library | undefined;
		const ids: string[] = [];
		await Promise.all(rows.map(async (row, i) => {
			if (row.state === "done") return;
			patch(i, { state: "uploading", pct: 0, error: undefined });
			const r = await send(formFor(subjectId, batchId, shared, row.overrides, row.file), (pct) => patch(i, { pct }));
			const id = r.materials?.[0]?.material.id;
			if (r.library) { latest = r.library; onLibrary(r.library); }
			if (id) { ids.push(id); patch(i, { state: "done", pct: 100, materialId: id }); }
			else patch(i, { state: "error", error: r.errors?.[0]?.error ?? r.error ?? "Could not upload." });
		}));
		if (ids.length > 1) await suggest(batchId, ids, latest);
		if (ids.length) setNote(`${ids.length} file${ids.length === 1 ? "" : "s"} added. Topics will appear as they are understood.`);
	};

	/** Gather the per-file digest proposals (they arrive in the background) and send them once, deduped per batch. */
	async function suggest(batchId: string, ids: string[], first?: Library) {
		let lib = first;
		for (let n = 0; n < 20; n++) {
			const sugg = (lib?.suggestions ?? []).filter((s) => !s.batchId && ids.includes(s.materialId));
			const settled = ids.every((id) => lib?.materials.find((m) => m.id === id)?.digest?.status !== "pending");
			if (sugg.length >= ids.length || (n > 0 && settled)) {
				const proposals = sugg.map((s) => ({ materialId: s.materialId, topics: s.topics }));
				if (!proposals.length) return;
				const res = await fetch("/api/study/library", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "suggest-batch", batchId, proposals }) }).then((r) => r.json() as Promise<{ library?: Library }>).catch(() => ({} as { library?: Library }));
				if (res.library) onLibrary(res.library);
				return;
			}
			await new Promise((r) => setTimeout(r, 3000));
			try { lib = (await (await fetch("/api/study/library")).json() as { library?: Library }).library ?? lib; } catch { /* keep polling */ }
		}
	}

	return (
		<div role="dialog" aria-label="Add files" data-testid="batch-sheet" className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[80vh] max-w-3xl flex-col gap-3 overflow-y-auto rounded-t-xl border border-border bg-card p-4 shadow-lg">
			<div className="flex items-center justify-between">
				<h2 className="text-[15px] font-semibold">Add {rows.length} file{rows.length === 1 ? "" : "s"}</h2>
				<button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={onClose} data-testid="batch-close">Close</button>
			</div>
			<div data-testid="batch-shared"><p className="mb-1 text-xs text-muted-foreground">Applies to every file; change one file with its Details.</p><TagFields value={shared} onChange={setShared} /></div>
			<ul className="flex flex-col gap-1" data-testid="batch-rows">
				{rows.map((r, i) => (
					<li key={`${r.file.name}-${i}`} className="rounded-md border border-border px-2 py-1.5 text-[13px]" data-testid="batch-row" data-state={r.state}>
						<div className="flex items-center gap-2">
							<span className="min-w-0 flex-1 truncate">{r.file.name}</span>
							<div className="h-[3px] w-24 shrink-0 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{ width: `${r.pct}%` }} /></div>
							<span className={`w-24 shrink-0 truncate text-right text-xs ${r.state === "error" ? "text-warning" : "text-muted-foreground"}`} title={r.error}>{r.state === "error" ? (r.error ?? "Failed") : r.state === "done" ? "Added" : r.state === "uploading" ? `${r.pct}%` : "Ready"}</span>
							{!started && <button type="button" className="text-xs text-primary" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>Details</button>}
							{!started && <button type="button" className="text-xs text-muted-foreground" aria-label={`Remove ${r.file.name}`} onClick={() => setRows((all) => all.filter((_, j) => j !== i))}>Remove</button>}
						</div>
						{open === i && !started && <div className="mt-1.5"><TagFields compact value={r.overrides} onChange={(overrides) => patch(i, { overrides })} /></div>}
					</li>
				))}
			</ul>
			{note && <p className="text-xs text-muted-foreground" role="status">{note}</p>}
			<div className="flex flex-wrap items-center gap-2">
				<input ref={pick} type="file" multiple hidden accept=".pdf,.md,.markdown,.txt,application/pdf" onChange={(e) => { add(e.currentTarget.files); e.currentTarget.value = ""; }} />
				<input ref={folder} type="file" hidden onChange={(e) => { add(e.currentTarget.files); e.currentTarget.value = ""; }} {...({ webkitdirectory: "", directory: "" } as Record<string, string>)} />
				<button type="button" className="rounded-md border px-2.5 py-1 text-xs" onClick={() => pick.current?.click()} data-testid="batch-more">Add more</button>
				<button type="button" className="rounded-md border px-2.5 py-1 text-xs" onClick={() => folder.current?.click()} data-testid="batch-folder">Add a folder</button>
				<span className="flex-1" />
				<button type="button" className="rounded-md bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-50" disabled={!rows.some((r) => r.state !== "done" && r.state !== "uploading")} onClick={() => { void start(); }} data-testid="batch-start">
					{started ? "Retry failed" : `Add ${rows.length} file${rows.length === 1 ? "" : "s"}`}
				</button>
			</div>
		</div>
	);
}
