"use client";

/** The detail panels for nodes picked on the map or in the 3D graph: an idea shows what it means and
 *  where it was covered; a topic shows its ideas and every chat tagged/placed under it. */
import Link from "next/link";
import { ideaTargetHref, type Library, type MapIdea, type MapSubject, type MapTopic } from "@/src/core";

export function IdeaCard({ picked, library, onClose }: { picked: { idea: MapIdea; subject: MapSubject; topic?: MapTopic }; library?: Library; onClose: () => void }) {
	// 02-T161: clicking a redirected idea id opens the topic it was promoted into; unknown ids stay plain.
	const topicHref = library ? ideaTargetHref(library, picked.idea.id) : undefined;
	return (
		<div className="flex max-h-full flex-col overflow-y-auto rounded-xl border bg-card/95 p-4 text-sm shadow-xl backdrop-blur" data-testid="map-idea-card">
			<div className="flex items-start justify-between gap-3 border-b pb-3">
				<div className="min-w-0">
					<div className="truncate text-xs text-muted-foreground">{picked.subject.name}{picked.topic ? ` › ${picked.topic.name}` : ""}</div>
					<div className="mt-0.5 text-base font-medium text-card-foreground">{picked.idea.name}</div>
				</div>
				<button type="button" aria-label="Close details" onClick={onClose} className="rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">×</button>
			</div>
			{topicHref && (
				<Link href={topicHref} data-testid="idea-open-topic" className="mt-2 inline-flex w-fit items-center gap-1 rounded-md border px-3 py-1.5 text-xs text-foreground hover:bg-accent">Open topic</Link>
			)}
			{picked.idea.summary && <p className="py-3 leading-relaxed text-muted-foreground">{picked.idea.summary}</p>}
			<section className="border-t py-3">
				<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Files · {picked.idea.files.length}</div>
				{picked.idea.files.length ? (
					<ul className="flex flex-col gap-1.5">
						{picked.idea.files.map((f) => (
							<li key={f.materialId} className="flex items-start justify-between gap-2">
								<Link href={f.href} className="min-w-0 hover:underline">{f.label}</Link>
								{f.pages && <span className="shrink-0 text-xs text-muted-foreground">pages {f.pages}</span>}
							</li>
						))}
					</ul>
				) : <p className="text-muted-foreground">None yet.</p>}
			</section>
			<section className="border-t pt-3">
				<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Chats · {picked.idea.chats.length}</div>
				{picked.idea.chats.length ? (
					<ul className="flex flex-col gap-1.5">
						{picked.idea.chats.map((c) => <li key={c.id}><Link href={c.href} className="hover:underline">{c.title}</Link></li>)}
					</ul>
				) : <p className="text-muted-foreground">No chat about it yet.</p>}
			</section>
		</div>
	);
}

/** The topic's chat links — shared by the map's topic card and the 3D graph's scope card. */
export function TopicChats({ chats }: { chats: MapTopic["chats"] }) {
	return (
		<section className="border-t py-3">
			<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Chats · {chats.length}</div>
			{chats.length ? (
				<ul className="flex flex-col gap-1.5">
					{chats.map((c) => <li key={c.id}><Link href={c.href} className="hover:underline">{c.title}</Link></li>)}
				</ul>
			) : <p className="text-muted-foreground">No chats about it yet.</p>}
		</section>
	);
}

/** The compact card a topic node selects on the 2D map. Open keeps the old
 *  destination (the topic page); the node click no longer navigates by itself. */
export function TopicCard({ picked, onClose }: { picked: { topic: MapTopic; subject: MapSubject }; onClose: () => void }) {
	return (
		<div className="flex max-h-full flex-col overflow-y-auto rounded-xl border bg-card p-4 text-sm shadow-xl" data-testid="map-topic-card">
			<div className="flex items-start justify-between gap-3 border-b pb-3">
				<div className="min-w-0">
					<div className="truncate text-xs text-muted-foreground">{picked.subject.name} › {picked.topic.name}</div>
					<div className="mt-0.5 text-base font-medium text-card-foreground">{picked.topic.name}</div>
				</div>
				<button type="button" aria-label="Close details" onClick={onClose} className="rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">×</button>
			</div>
			<p className="py-3 leading-relaxed text-muted-foreground">
				{picked.topic.ideas.length ? picked.topic.ideas.map((i) => i.name).join(", ") : "No ideas yet."}
			</p>
			<TopicChats chats={picked.topic.chats} />
			<Link href={picked.topic.href} className="mt-3 inline-flex w-fit items-center gap-1 rounded-md border px-3 py-1.5 text-xs text-foreground hover:bg-accent">Open</Link>
		</div>
	);
}
