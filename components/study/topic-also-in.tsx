"use client";

/**
 * 01-T183: the "Also in: <Subject> › <Topic>" section on a topic detail page.
 * The peer label always comes from the OTHER end of a cross-subject link, so a
 * topic never names itself. linkedom/static-markup friendly (no jsdom).
 */
import Link from "next/link";
import { Link2Icon } from "lucide-react";
import { endpointKey, resolveEndpoint, type Library, type LinkRelation } from "@/src/core";
import { useStudyLinks } from "./use-study-links";

export function TopicAlsoIn({ library, topicId }: { library: Library; topicId: string }) {
	const { links } = useStudyLinks();
	const own = endpointKey({ kind: "topic", id: topicId });
	const lines = links.flatMap((l) => {
		if (endpointKey(l.a) !== own && endpointKey(l.b) !== own) return [];
		const peer = endpointKey(l.a) === own ? l.b : l.a;
		const resolved = resolveEndpoint(library, peer);
		if (!resolved || resolved.subjectId === topicId) return [];
		return [{ relation: l.relation as LinkRelation, subjectName: resolved.subjectName, nodeName: resolved.name, href: resolved.href }];
	});
	if (!lines.length) return null;
	return (
		<section className="mt-6" data-testid="topic-also-in">
			<h2 className="mb-2 text-[11px] font-medium uppercase tracking-widest text-muted-foreground">Also in</h2>
			<ul className="flex flex-col gap-1.5">
				{lines.map((line, i) => (
					<li key={`${line.href}:${i}`} data-testid="topic-also-in-line" data-relation={line.relation} className="flex items-center gap-1.5 text-sm">
						<Link2Icon size={13} className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span className={`size-1.5 shrink-0 rounded-full ${line.relation === "same" ? "bg-primary" : "border border-muted-foreground"}`} aria-hidden="true" />
						<span>Also in: <Link href={line.href} className="hover:underline">{line.subjectName} › {line.nodeName}</Link> · {line.relation}</span>
					</li>
				))}
			</ul>
		</section>
	);
}
