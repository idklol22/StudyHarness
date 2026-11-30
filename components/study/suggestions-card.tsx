"use client";

/**
 * Topics and ideas the learner controls (owner 2026-11-19). Suggestions now live as faint inline
 * ghost rows in the sidebar topic tree; this module keeps the learner's own topic/idea controls.
 *  - PutInTopic: choose the topic for a file yourself (an existing one or a new name); its ideas are then found.
 *  - IdeasSection: a topic's (or the subject's own) ideas, each editable, removable, and linked to its files and chats.
 */
import { useState } from "react";
import Link from "next/link";
import { PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { ideasOf, topicsOf, type Library } from "@/src/core";
import { AlsoInLines } from "./idea-card";
import { alsoInView, useStudyLinks } from "./use-study-links";

type Act = (body: unknown) => Promise<void>;

const chip = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]";
const input = "h-7 min-w-0 rounded-md border border-border bg-background px-2 text-sm outline-none focus-visible:border-ring";

/** Choose a file's topic yourself (move), or add it to another topic as well (link): an existing topic or a new one. */
export function PutInTopic({ library, subjectId, materialId, act, onDone, mode = "move" }: { library: Library; subjectId: string; materialId: string; act: Act; onDone: () => void; mode?: "move" | "link" }) {
	const file = library.materials.find((m) => m.id === materialId);
	// Topics that already hold this file are not offered again.
	const topics = topicsOf(library, subjectId).filter((t) => !library.materials.some((m) => m.sha256 === file?.sha256 && m.scope.topicId === t.id));
	const [topicId, setTopicId] = useState(topics[0]?.id ?? "");
	const [name, setName] = useState("");
	const [ideas, setIdeas] = useState<string[]>([]);
	const [idea, setIdea] = useState("");
	const addIdea = () => { const v = idea.trim(); if (v && !ideas.includes(v)) setIdeas((l) => [...l, v]); setIdea(""); };
	return (
		<form className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid="put-in-topic" onSubmit={(e) => { e.preventDefault(); void act({ action: mode === "link" ? "link-material" : "assign-material", id: materialId, ...(topicId ? { topicId } : { newTopicName: name }), ...(ideas.length ? { ideas } : {}) }).then(onDone); }}>
			<select value={topicId} onChange={(e) => setTopicId(e.target.value)} aria-label="Topic" className={`${input} text-xs`}>
				{topics.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
				<option value="">New topic…</option>
			</select>
			{!topicId && <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Topic name" maxLength={80} aria-label="New topic name" className={`${input} w-48`} />}
			<div className="flex basis-full flex-wrap items-center gap-1" data-testid="put-in-topic-ideas">
				{ideas.map((n) => <span key={n} className={chip}>{n}<button type="button" aria-label={`Remove ${n}`} onClick={() => setIdeas((l) => l.filter((x) => x !== n))} className="text-muted-foreground hover:text-destructive"><XIcon className="size-3" /></button></span>)}
				<input value={idea} onChange={(e) => setIdea(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addIdea(); } }} placeholder="+ key idea (optional, Enter to add)" aria-label="Add a key idea" maxLength={60} className="h-6 w-60 rounded-full border border-dashed bg-transparent px-2 text-[11px] outline-none focus-visible:border-ring" />
			</div>
			<button type="submit" disabled={!topicId && !name.trim()} className="h-7 rounded-md bg-primary px-3 font-medium text-primary-foreground disabled:opacity-50">{mode === "link" ? "Add to topic" : "Move here"}</button>
			<button type="button" onClick={onDone} className="h-7 rounded-md border px-2 hover:bg-accent">Cancel</button>
			<span className="basis-full text-muted-foreground">{mode === "link" ? "The file stays where it is and also joins this topic (one stored copy); its ideas for this topic are found too." : "The file moves into the topic and its ideas are found for it (you can edit them after)."}</span>
		</form>
	);
}

export function IdeasSection({ library, subjectId, topicId, chatTitles, act }: { library: Library; subjectId: string; topicId?: string; chatTitles: ReadonlyMap<string, string>; act: Act }) {
	const ideas = ideasOf(library, { subjectId, ...(topicId ? { topicId } : {}) });
	const { links } = useStudyLinks();
	const [editing, setEditing] = useState<string | null>(null);
	const [draft, setDraft] = useState({ name: "", summary: "" });
	const [newIdea, setNewIdea] = useState("");
	const scope = { subjectId, ...(topicId ? { topicId } : {}) };
	if (!ideas.length && !topicId) return null;
	return (
		<section className="mt-6" data-testid="ideas-section">
			<h2 className="mb-2 text-[11px] font-medium uppercase tracking-widest text-muted-foreground">{topicId ? "Key ideas" : "Ideas across the subject"}</h2>
			<ul className="flex flex-col gap-1.5">
				{ideas.map((i) => (
					<li key={i.id} className="group rounded-lg border px-3 py-2 text-sm">
						{editing === i.id ? (
							<form className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); void act({ action: "edit-idea", ...scope, id: i.id, name: draft.name, summary: draft.summary }).then(() => setEditing(null)); }}>
								<input autoFocus value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} aria-label="Idea name" maxLength={60} className={`${input} font-medium`} />
								<input value={draft.summary} onChange={(e) => setDraft((d) => ({ ...d, summary: e.target.value }))} aria-label="What it means" placeholder="What it means (one line)" maxLength={240} className={`${input} text-xs`} />
								<div className="flex gap-2"><button type="submit" className="h-7 rounded-md bg-primary px-3 text-xs text-primary-foreground">Save</button><button type="button" onClick={() => setEditing(null)} className="h-7 rounded-md border px-2 text-xs">Cancel</button></div>
							</form>
						) : (
							<>
								<div className="flex items-start gap-2">
									<div className="min-w-0 flex-1 font-medium">{i.name}</div>
									<button type="button" aria-label={`Edit ${i.name}`} onClick={() => { setEditing(i.id); setDraft({ name: i.name, summary: i.summary }); }} className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"><PencilIcon className="size-3.5" /></button>
									<button type="button" aria-label={`Remove ${i.name}`} onClick={() => void act({ action: "remove-idea", ...scope, id: i.id })} className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"><Trash2Icon className="size-3.5" /></button>
								</div>
								{links.length > 0 && (() => {
									const also = alsoInView(library, links, { kind: "idea", id: i.id });
									return <AlsoInLines lines={also.lines} more={also.more} className="ml-3.5 mt-1" />;
								})()}
								{i.summary && <div className="text-xs text-muted-foreground">{i.summary}</div>}
								{(i.files.length > 0 || i.chats.length > 0) && (
									<div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
										{i.files.map((f) => { const m = library.materials.find((x) => x.id === f.materialId); return m ? <span key={f.materialId} className="text-muted-foreground">{m.fileName}{f.pages ? ` · p. ${f.pages}` : ""}</span> : null; })}
										{i.chats.map((c) => <Link key={c} href={`/chat/${c}`} className="text-primary hover:underline">{chatTitles.get(c) ?? "Chat"}</Link>)}
									</div>
								)}
							</>
						)}
					</li>
				))}
			</ul>
			<form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newIdea.trim()) void act({ action: "add-idea", ...scope, name: newIdea }).then(() => setNewIdea("")); }}>
				<input value={newIdea} onChange={(e) => setNewIdea(e.target.value)} placeholder="Add an idea" aria-label="Add an idea" maxLength={60} className={`${input} h-8 flex-1`} />
				<button type="submit" disabled={!newIdea.trim()} className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-xs hover:bg-accent disabled:opacity-50"><PlusIcon className="size-3.5" />Add</button>
			</form>
		</section>
	);
}
