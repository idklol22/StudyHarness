"use client";

/**
 * T99 — the connected phone thread. Owns the GET/POST requests, the 5 s
 * visibility-gated poll, the optimistic send and the subject picker for the
 * NEXT outgoing message. All rendering lives in the pure `PhoneView`; all
 * recording lives in `VoiceRecorder`.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { MicIcon, PaperclipIcon, SendIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PHONE_MAX_ATTACHMENTS, PHONE_MAX_FILE_BYTES, type MessageView } from "@/src/core";
import { PhoneView } from "./phone-view";
import { VoiceRecorder, type AudioDraft } from "./voice-recorder";
import {
	PHONE_CACHE_KEY,
	PHONE_EVENT,
	PHONE_LAST_SEEN_KEY,
	type PhoneCacheRow,
	type DraftAttachment,
	type SubjectOption,
} from "./phone-shared";

/** Defensive cache read: a truncated or hand-edited value never throws. */
function readCache(): PhoneCacheRow[] {
	try {
		const raw = localStorage.getItem(PHONE_CACHE_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.flatMap((value): PhoneCacheRow[] => {
			if (!value || typeof value !== "object") return [];
			const row = value as Record<string, unknown>;
			if (typeof row.id !== "string" || typeof row.createdAt !== "string") return [];
			if (row.sender !== "planner" && row.sender !== "harness") return [];
			return [{ id: row.id, createdAt: row.createdAt, sender: row.sender }];
		});
	} catch {
		return [];
	}
}

function writeCache(messages: readonly PhoneCacheRow[]): void {
	try { localStorage.setItem(PHONE_CACHE_KEY, JSON.stringify(messages)); } catch { /* private mode */ }
}

/** Persist the cache and tell the rail (and any other listener) about it. */
function publish(messages: readonly PhoneCacheRow[]): void {
	writeCache(messages);
	try {
		window.dispatchEvent(new CustomEvent(PHONE_EVENT, { detail: { messages } }));
	} catch { /* no window in tests that only render PhoneView */ }
}

const cacheRows = (messages: readonly MessageView[]): PhoneCacheRow[] =>
	messages
		.filter((row) => !row.deletedAt)
		.map((row) => ({ id: row.id, createdAt: row.createdAt, sender: row.sender }));

const isImage = (mime: string) => mime.startsWith("image/");
const isAudio = (mime: string) => mime.startsWith("audio/");
/** Unknown mime types are rejected before anything is uploaded. */
const supportedMime = (mime: string) => isImage(mime) || isAudio(mime);

/** Turn a picked image into the upload draft attachment. Unknown mime types
 *  are rejected here, before anything is uploaded. */
async function toDraftAttachment(file: File): Promise<DraftAttachment | null> {
	if (!supportedMime(file.type)) return null;
	if (!file.size || file.size > PHONE_MAX_FILE_BYTES) return null;
	const bytes = new Uint8Array(await file.arrayBuffer());
	const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
	const sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	return {
		sha256,
		name: file.name,
		mime: file.type,
		bytes: file.size,
		file,
	};
}

type LoadState = {
	state: "loading" | "ready" | "error";
	messages: MessageView[];
	error: string;
};

export function PhoneScreen({ initialConfigured }: { initialConfigured: boolean }) {
	const [configured, setConfigured] = useState(initialConfigured);
	const [load, setLoad] = useState<LoadState>({ state: "loading", messages: [], error: "" });
	const [subjects, setSubjects] = useState<SubjectOption[]>([]);
	const [subjectId, setSubjectId] = useState<string | null>(null);
	const [text, setTextState] = useState("");
	const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
	const [sending, setSending] = useState(false);
	const [sendError, setSendError] = useState("");
	const [recording, setRecording] = useState(false);
	const [permissionDenied, setPermissionDenied] = useState(false);
	const pickerRef = useRef<HTMLInputElement>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const dwellRef = useRef<number | undefined>(undefined);
	const messagesRef = useRef<MessageView[]>([]);
	messagesRef.current = load.messages;

	/** Visible dwell of 1.5 s marks everything as seen and re-emits. */
	const markSeen = useCallback(() => {
		if (document.visibilityState !== "visible") return;
		window.clearTimeout(dwellRef.current);
		dwellRef.current = window.setTimeout(() => {
			try { localStorage.setItem(PHONE_LAST_SEEN_KEY, new Date().toISOString()); } catch { /* private mode */ }
			publish(cacheRows(messagesRef.current));
		}, 1500);
	}, []);

	/** Refetch: keep the last good data on failure, never blank the thread. */
	const refresh = useCallback(async (initial = false) => {
		if (initial) setLoad((previous) => ({ ...previous, state: "loading", error: "" }));
		try {
			const response = await fetch("/api/phone/messages", { cache: "no-store" });
			if (!response.ok) throw new Error(`Phone request failed (${response.status}).`);
			const data = (await response.json()) as
				| { configured: false }
				| { configured: true; messages: MessageView[] };
			if (!data.configured) {
				setConfigured(false);
				setLoad((previous) => ({ ...previous, state: "ready", messages: [], error: "" }));
				return;
			}
			setConfigured(true);
			const rows = Array.isArray(data.messages) ? data.messages : [];
			setLoad({ state: "ready", messages: rows, error: "" });
			publish(cacheRows(rows));
			markSeen();
		} catch {
			setLoad((previous) => ({
				...previous,
				state: initial ? "error" : previous.state,
				error: previous.error || "Couldn't load messages.",
			}));
		}
	}, [markSeen]);

	/** First load. */
	useEffect(() => { void refresh(true); }, [refresh]);

	/** 5 s poll, only while the document is visible. */
	useEffect(() => {
		const timer = window.setInterval(() => {
			if (document.visibilityState === "visible") void refresh();
		}, 5000);
		return () => { window.clearInterval(timer); window.clearTimeout(dwellRef.current); };
	}, [refresh]);

	/** Library subjects for the picker. */
	useEffect(() => {
		let live = true;
		fetch("/api/study/library", { cache: "no-store" })
			.then((response) => (response.ok ? response.json() : Promise.reject(new Error("library"))))
			.then((data) => {
				const list = (data as { library?: { subjects?: SubjectOption[] } }).library?.subjects ?? [];
				if (live) setSubjects(list);
			})
			.catch(() => { if (live) setSubjects([]); });
		return () => { live = false; };
	}, []);

	const grow = useCallback(() => {
		const node = textareaRef.current;
		if (!node) return;
		node.style.height = "24px";
		node.style.height = `${Math.min(node.scrollHeight, 120)}px`;
	}, []);

	const setText = useCallback((value: string) => {
		setTextState(value);
		setSendError("");
		grow();
	}, [grow]);

	const addFiles = useCallback(async (files: readonly File[]) => {
		const room = PHONE_MAX_ATTACHMENTS - attachments.length;
		if (room <= 0) return;
		const prepared: DraftAttachment[] = [];
		for (const file of files.slice(0, room)) {
			const attachment = await toDraftAttachment(file);
			if (attachment) prepared.push(attachment);
		}
		if (prepared.length) setAttachments((previous) => [...previous, ...prepared].slice(0, PHONE_MAX_ATTACHMENTS));
	}, [attachments.length]);

	const onPick = useCallback((files: FileList | null) => {
		if (!files?.length) return;
		void addFiles(Array.from(files));
	}, [addFiles]);

	const removeAttachment = useCallback((index: number) => {
		setAttachments((previous) => previous.filter((_, i) => i !== index));
	}, []);

	const onRecorderDone = useCallback((audio: import("./voice-recorder").AudioDraft) => {
		const file = new File([audio.blob], audio.name, { type: audio.mime });
		const attachment: DraftAttachment = {
			sha256: audio.sha256,
			name: audio.name,
			mime: audio.mime,
			bytes: audio.bytes,
			durationSec: audio.durationSec,
			file,
		};
		setAttachments((previous) => [...previous, attachment].slice(0, PHONE_MAX_ATTACHMENTS));
		setRecording(false);
	}, []);

	const onRecorderDenied = useCallback(() => {
		setPermissionDenied(true);
		setRecording(false);
	}, []);

	const onRecorderCancel = useCallback(() => setRecording(false), []);

	const sendNow = useCallback(async () => {
		if (sending || recording) return;
		const bodyText = text;
		const files = attachments;
		if (!bodyText.trim() && !files.length) return;

		const tempId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		const now = new Date().toISOString();
		const optimistic: MessageView = {
			id: tempId,
			subjectId,
			topicId: null,
			sender: "harness",
			text: bodyText,
			attachments: files.map((file) => ({
				sha256: file.sha256, name: file.name, mime: file.mime, bytes: file.bytes,
				...(file.durationSec !== undefined ? { durationSec: file.durationSec } : {}),
			})),
			createdAt: now,
			updatedAt: now,
			deliveredAt: null,
			deletedAt: null,
			status: "queued",
		};

		setSending(true);
		setTextState("");
		setSendError("");
		setAttachments([]);
		setLoad((previous) => ({ ...previous, messages: [...previous.messages, optimistic] }));

		const form = new FormData();
		form.set("text", bodyText);
		if (subjectId) form.set("subjectId", subjectId);
		for (const file of files) form.append("files", file.file);

		try {
			const response = await fetch("/api/phone/message", { method: "POST", body: form, cache: "no-store" });
			if (!response.ok) {
				const body = (await response.json().catch(() => ({}))) as { error?: string };
				throw new Error(body.error ?? "Couldn't send message.");
			}
			const data = (await response.json()) as { configured: false } | { configured: true; message: MessageView };
			if (!data.configured) throw new Error("Cloud sync isn't configured.");
			setLoad((previous) => ({
				...previous,
				messages: previous.messages.map((row) => (row.id === tempId ? data.message : row)),
			}));
			publish([...readCache(), ...cacheRows([data.message])]);
			void refresh();
		} catch (error) {
			setLoad((previous) => ({ ...previous, messages: previous.messages.filter((row) => row.id !== tempId) }));
			setTextState(bodyText);
			setSendError(error instanceof Error ? error.message : "Couldn't send message.");
			setAttachments(files);
		} finally {
			setSending(false);
		}
	}, [sending, recording, text, attachments, subjectId, refresh]);

	/** Enter (no Shift) sends; Shift+Enter must never send. */
	const onComposerKeyDown = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			void sendNow();
		}
	}, [sendNow]);

	const subject = subjects.find((item) => item.id === subjectId) ?? null;
	const canSend = !configured || sending || (!text.trim() && !attachments.length);
	/** A drag-and-drop onto the composer must never open a file. */
	const stopDrop = (event: React.DragEvent) => { event.preventDefault(); event.stopPropagation(); };

	const composer = configured ? (
		<div className="border-t border-border p-3" onDragOver={stopDrop} onDrop={stopDrop}>
			<div className="mx-auto w-full max-w-[720px]">
				{recording ? (
					<VoiceRecorder
						onDone={onRecorderDone}
						onCancel={onRecorderCancel}
						onDenied={() => { setPermissionDenied(true); setRecording(false); }}
					/>
				) : (
					<>
						{attachments.length > 0 && (
							<div className="mb-2 flex max-w-[420px] flex-wrap gap-2">
								{attachments.map((file, index) => (
									<div key={`${file.sha256}-${index}`} className="flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-xs">
										<span className="max-w-[180px] truncate">{file.name}</span>
										<button
											type="button"
											aria-label={`Remove ${file.name}`}
											onClick={() => removeAttachment(index)}
											className="rounded focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
										>
											<XIcon className="size-3" aria-hidden="true" />
										</button>
									</div>
								))}
							</div>
						)}
						<Textarea
							ref={textareaRef}
							value={text}
							onChange={(event) => setText(event.target.value)}
							onKeyDown={onComposerKeyDown}
							placeholder="Message your phone"
							aria-label="Message your phone"
							rows={1}
							className="min-h-6 resize-none rounded-none border-0 border-b border-border bg-transparent px-0 py-1 text-sm focus-visible:border-ring focus-visible:ring-0"
						/>
						<div className="mt-2 flex items-center justify-between gap-2">
							<div className="flex items-center gap-1">
								<input
									ref={pickerRef}
									type="file"
									accept="image/*"
									multiple
									hidden
									onChange={(event) => { onPick(event.target.files); event.target.value = ""; }}
								/>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label="Attach images"
									title="Attach images"
									onClick={() => pickerRef.current?.click()}
									className="size-8 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
								>
									<PaperclipIcon className="size-[18px]" aria-hidden="true" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label="Record voice memo"
									title="Record voice memo"
									onClick={() => { setPermissionDenied(false); setRecording(true); }}
									className="size-8 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
								>
									<MicIcon className="size-[18px]" aria-hidden="true" />
								</Button>
							</div>
							<Button
								type="button"
								size="sm"
								aria-label="Send"
								disabled={canSend}
								onClick={() => void sendNow()}
								className="h-8 rounded-md bg-primary px-3 text-primary-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
							>
								Send
							</Button>
						</div>
						{permissionDenied && (
							<p className="mt-1 text-xs text-destructive" role="alert">Microphone permission denied</p>
						)}
						{sendError && <p className="mt-1 text-xs text-destructive" role="alert">{sendError}</p>}
					</>
				)}
			</div>
		</div>
	) : null;

	return (
		<PhoneView
			messages={load.messages}
			loading={load.state === "loading"}
			error={load.error}
			configured={configured}
			subject={subject}
			subjects={subjects}
			onPickSubject={setSubjectId}
			onRetry={() => void refresh(true)}
		>
			{composer}
		</PhoneView>
	);
}
