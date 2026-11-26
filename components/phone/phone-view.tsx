"use client";

/**
 * T99 — pure presentation for the Phone thread. Nothing here fetches, polls,
 * writes storage or owns conversation state beyond the image lightbox (which
 * is view state, not conversation state). `PhoneScreen` supplies every value,
 * so this file can be static-rendered in tests without a router or a browser.
 *
 * Theme tokens only: no hard-coded hex, no glass. Focus is always the single
 * ring via `focus-visible:ring-1 focus-visible:ring-ring`.
 */

import { useEffect, useState } from "react";
import { XIcon } from "lucide-react";
import type { MessageView, SubjectOption } from "./phone-shared";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const STATUS_LABEL: Record<MessageView["status"], string> = {
	queued: "Queued",
	sent: "Sent",
	received: "Received",
};

/** Local HH:MM (no seconds, no zone), from the same clock the reader uses. */
function timeOf(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** One attachment: images in a 2-col grid, audio as a native player + duration. */
export function AttachmentView({
	attachments,
	onOpenImage,
}: {
	attachments: MessageView["attachments"];
	onOpenImage?: (sha256: string) => void;
}) {
	const images = attachments.filter((file) => file.mime.startsWith("image/"));
	const audio = attachments.filter((file) => file.mime.startsWith("audio/"));
	return (
		<>
			{images.length > 0 && (
				<div className="mt-2 grid grid-cols-2 gap-1.5" data-testid="phone-images">
					{images.map((file) => (
						<button
							type="button"
							key={file.sha256}
							data-testid="phone-image"
							aria-label={`Open image ${file.name}`}
							onClick={() => onOpenImage?.(file.sha256)}
							className="overflow-hidden rounded-md border border-border bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
						>
							{/* eslint-disable-next-line @next/next/no-img-element */}
							<img
								src={`/api/phone/file/${file.sha256}`}
								alt={file.name}
								className="max-w-[260px] max-h-[180px] rounded-md object-cover"
							/>
						</button>
					))}
				</div>
			)}
			{audio.map((file) => (
				<div key={file.sha256} className="mt-2 flex flex-col gap-1" data-testid="phone-audio">
					<audio controls preload="none" className="h-9 w-[240px]" src={`/api/phone/file/${file.sha256}`} />
					{file.durationSec !== undefined && (
						<span className="text-[11px] text-muted-foreground tabular-nums">
							{Math.round(file.durationSec)}s
						</span>
					)}
				</div>
			))}
		</>
	);
}

/** One bubble: subject above, body inside, status/time underneath. */
export function MessageBubble({
	message,
	subjectName,
	onOpenImage,
}: {
	message: MessageView;
	subjectName?: string;
	onOpenImage?: (sha256: string) => void;
}) {
	const mine = message.sender === "harness";
	return (
		<div data-testid="phone-message" className={cn("flex w-full flex-col gap-1", mine ? "items-end" : "items-start")}>
			{subjectName && (
				<span className="text-[11px] text-muted-foreground">{subjectName}</span>
			)}
			<div
				data-testid="phone-bubble"
				className={cn(
					"max-w-[min(78%,520px)] max-sm:max-w-[88%] rounded-lg px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words",
					mine
						? "ml-auto bg-primary text-primary-foreground"
						: "mr-auto border border-border bg-card text-card-foreground",
				)}
			>
				{message.text && <span>{message.text}</span>}
				{message.attachments.length > 0 && (
					<AttachmentView attachments={message.attachments} onOpenImage={onOpenImage} />
				)}
			</div>
			<span className="text-[11px] text-muted-foreground tabular-nums">
				{mine ? STATUS_LABEL[message.status] : timeOf(message.createdAt)}
			</span>
		</div>
	);
}

/** The full-screen lightbox. Esc closes it; clicks on the scrim close it too. */
function ImageOverlay({ sha256, onClose }: { sha256: string; onClose: () => void }) {
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);
	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Image preview"
			data-testid="phone-image-overlay"
			className="fixed inset-0 z-50 flex items-center justify-center"
			style={{ background: "var(--lh-scrim)" }}
			onClick={onClose}
		>
			{/* eslint-disable-next-line @next/next/no-img-element */}
			<img
				src={`/api/phone/file/${sha256}`}
				alt="Attachment preview"
				className="object-contain max-w-[92vw] max-h-[88vh]"
				onClick={(event) => event.stopPropagation()}
			/>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				aria-label="Close image"
				onClick={onClose}
				className="absolute top-4 right-4 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
			>
				<XIcon className="size-5" aria-hidden="true" />
			</Button>
		</div>
	);
}

export interface PhoneViewProps {
	/** Newest-first rows, already filtered of tombstones by the screen. */
	messages: MessageView[];
	loading: boolean;
	error: string | null;
	configured: boolean;
	/** The subject for the *next* outgoing message. */
	subject: SubjectOption | null;
	subjects: SubjectOption[];
	onPickSubject: (subjectId: string | null) => void;
	onRetry: () => void;
	children?: React.ReactNode;
}

/**
 * The thread, header, empty/error/loading/unconfigured states and the lightbox.
 * The composer is passed as `children` so `PhoneScreen` owns all send state.
 */
export function PhoneView({
	messages,
	loading,
	error,
	configured,
	subject,
	subjects,
	onPickSubject,
	onRetry,
	children,
}: PhoneViewProps) {
	const [preview, setPreview] = useState<string | null>(null);
	const [pickerOpen, setPickerOpen] = useState(false);

	return (
		<div className="flex h-dvh min-w-0 flex-col bg-background text-foreground">
			<header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
				<span className="text-[17px] font-semibold max-sm:text-[15px]">Phone</span>
				<div className="flex min-w-0 items-center gap-3">
					<div className="relative">
						<button
							type="button"
							data-testid="subject-chip"
							aria-label="Choose subject"
							aria-expanded={pickerOpen}
							onClick={() => setPickerOpen((open) => !open)}
							className="h-6 rounded-full border border-border bg-muted px-2 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
						>
							{subject?.name ?? "No subject"}
						</button>
						{pickerOpen && (
							<div
								role="listbox"
								aria-label="Subjects"
								data-testid="subject-picker"
								className="absolute right-0 top-7 z-40 max-h-64 w-48 overflow-y-auto rounded-md border border-border bg-card p-1 text-card-foreground shadow-lg"
							>
								<button
									type="button"
									role="option"
									aria-selected={subject === null}
									data-testid="subject-option-none"
									onClick={() => { onPickSubject(null); setPickerOpen(false); }}
									className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
								>
									<span className="size-2 shrink-0 rounded-full border border-border" aria-hidden="true" />
									No subject
								</button>
								{subjects.map((item) => (
									<button
										type="button"
										role="option"
										aria-selected={subject?.id === item.id}
										key={item.id}
										data-testid={`subject-option-${item.id}`}
										onClick={() => { onPickSubject(item.id); setPickerOpen(false); }}
										className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
									>
										<span
											className="size-2 shrink-0 rounded-full"
											style={{ background: item.color ?? "var(--muted-foreground)" }}
											aria-hidden="true"
										/>
										{item.name}
									</button>
								))}
							</div>
						)}
					</div>
					<span className="text-[11px] text-muted-foreground" data-testid="phone-sync">
						{configured ? "Synced" : "Offline"}
					</span>
				</div>
			</header>

			<main className="flex-1 min-h-0 overflow-y-auto" data-testid="phone-thread">
				<div className="mx-auto w-full max-w-[720px] px-4 py-3">
					{!configured ? (
						<div className="flex h-full min-h-40 items-center justify-center px-4 text-center text-sm text-muted-foreground">
							Cloud sync isn&apos;t configured. Add HUB_URL and HUB_TOKEN in Settings → Keys.
						</div>
					) : error ? (
						<div className="flex h-full min-h-40 flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
							<span>{error}</span>
							<Button type="button" variant="outline" size="sm" onClick={onRetry} data-testid="phone-retry">
								Retry
							</Button>
						</div>
					) : loading ? (
						<div className="flex flex-col gap-2" data-testid="phone-skeleton">
							{[0, 1, 2].map((index) => (
								<div key={index} className={cn("h-9 w-40 rounded-lg bg-muted", index === 1 ? "ml-auto" : "mr-auto")} />
							))}
						</div>
					) : messages.length === 0 ? (
						<div className="flex h-full min-h-40 items-center justify-center text-sm text-muted-foreground">
							No messages yet. Say hello.
						</div>
					) : (
						<div className="flex flex-col gap-2">
							{/* Newest-first from the server; the thread reads oldest → newest. */}
							{[...messages].reverse().map((message) => (
								<MessageBubble
									key={message.id}
									message={message}
									subjectName={subjects.find((item) => item.id === message.subjectId)?.name}
									onOpenImage={setPreview}
								/>
							))}
						</div>
					)}
				</div>
			</main>

			{children}

			{preview && <ImageOverlay sha256={preview} onClose={() => setPreview(null)} />}
		</div>
	);
}
