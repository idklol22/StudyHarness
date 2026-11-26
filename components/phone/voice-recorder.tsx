"use client";

/**
 * T99 — MediaRecorder voice memo capture for the phone composer. `pickAudioMime`
 * is a pure capability choice; the component owns the recorder lifecycle and
 * renders the 36px recording row. The composer swaps this in while recording.
 *
 * Only theme tokens are used: destructive dot, muted timer, ghost Cancel.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/** The exact blob mime the recorder must produce. Capability order is the
 *  contract: audio/mp4 first (iPhone Safari), then audio/webm (Chrome). */
export function pickAudioMime(isSupported: (mime: string) => boolean): string | null {
	for (const mime of ["audio/mp4", "audio/webm"] as const) {
		if (isSupported(mime)) return mime;
	}
	return null;
}

/** A finished, upload-ready voice memo. `sha256` and `durationSec` are taken
 *  from the exact bytes/blob that will be uploaded, never recomputed later. */
export interface AudioDraft {
	blob: Blob;
	mime: string;
	name: string;
	bytes: number;
	sha256: string;
	durationSec: number;
}

const MAX_RECORD_SECONDS = 120;

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
	const buffer = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
	return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

const clock = (seconds: number) =>
	`${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

export interface VoiceRecorderProps {
	/** A memo was recorded (by Send or the 120s ceiling) and should be attached. */
	onDone: (audio: AudioDraft) => void;
	/** Permission/support/auto-stop-without-bytes failure — reset composer. */
	onDenied: () => void;
	/** The user cancelled by Cancel or Esc — discard the bytes. */
	onCancel: () => void;
}

export function VoiceRecorder({ onDone, onDenied, onCancel }: VoiceRecorderProps) {
	const [seconds, setSeconds] = useState(0);
	const recorderRef = useRef<MediaRecorder | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const chunksRef = useRef<Blob[]>([]);
	const mimeRef = useRef("");
	const startedAtRef = useRef(0);
	const finishedRef = useRef(false);
	const intentRef = useRef<"done" | "cancel">("cancel");
	const callbacks = useRef({ onDone, onDenied, onCancel });
	callbacks.current = { onDone, onDenied, onCancel };

	/** Turn the collected chunks into an upload-ready memo, once. */
	const finalise = useCallback(async (): Promise<AudioDraft | null> => {
		if (finishedRef.current) return null;
		finishedRef.current = true;
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		recorderRef.current = null;
		const chunks = chunksRef.current;
		chunksRef.current = [];
		if (!chunks.length) return null;
		// Use the exact mime the recorder was created with, not a chunk's own.
		const mime = mimeRef.current;
		const blob = new Blob(chunks as BlobPart[], { type: mime });
		const bytes = new Uint8Array(await blob.arrayBuffer());
		const durationSec = Math.max(0, (Date.now() - startedAtRef.current) / 1000);
		const name = mime.includes("mp4") ? "voice-memo.m4a" : "voice-memo.webm";
		return { blob, mime, name, bytes: bytes.length, sha256: await sha256Hex(bytes), durationSec };
	}, []);

	/** Stop the recorder and dispatch to the selected intent. */
	const finish = useCallback(async (intent: "done" | "cancel") => {
		intentRef.current = intent;
		const recorder = recorderRef.current;
		if (recorder && recorder.state !== "inactive") recorder.stop();
		else {
			const audio = await finalise();
			if (intent === "cancel" || !audio) callbacks.current.onCancel();
			else callbacks.current.onDone(audio);
		}
	}, [finalise]);

	/** Esc cancels recording; it never sends. */
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				void finish("cancel");
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [finish]);

	/** Ask for the mic and start recording on mount (the composer swaps us in
	 *  from a click, so the gesture has already happened). Any failure resets
	 *  the composer through onDenied so no stuck "recording" row remains. */
	useEffect(() => {
		let live = true;
		const fail = () => { if (live) callbacks.current.onDenied(); };
		const start = async () => {
			if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
				fail();
				return;
			}
			const mime = pickAudioMime((candidate) => MediaRecorder.isTypeSupported(candidate));
			if (!mime) { fail(); return; }
			let stream: MediaStream;
			try {
				stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			} catch {
				fail();
				return;
			}
			if (!live) {
				for (const track of stream.getTracks()) track.stop();
				return;
			}
			streamRef.current = stream;
			mimeRef.current = mime;
			let recorder: MediaRecorder;
			try {
				recorder = new MediaRecorder(stream, { mimeType: mime });
			} catch {
				for (const track of stream.getTracks()) track.stop();
				fail();
				return;
			}
			recorderRef.current = recorder;
			chunksRef.current = [];
			startedAtRef.current = Date.now();
			recorder.ondataavailable = (event: BlobEvent) => {
				if (event.data && event.data.size) chunksRef.current.push(event.data);
			};
			recorder.onstop = () => {
				void finalise().then((audio) => {
					if (intentRef.current === "cancel" || !audio) callbacks.current.onCancel();
					else callbacks.current.onDone(audio);
				});
			};
			recorder.start();
		};
		void start();
		return () => {
			live = false;
			for (const track of streamRef.current?.getTracks() ?? []) track.stop();
			streamRef.current = null;
			if (recorderRef.current && recorderRef.current.state !== "inactive") {
				recorderRef.current.onstop = null;
				recorderRef.current.stop();
			}
			recorderRef.current = null;
		};
	}, [finalise]);

	/** mm:ss tick + the 120s ceiling (auto-stop attaches the memo to the draft). */
	useEffect(() => {
		const timer = window.setInterval(() => {
			const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
			setSeconds(elapsed);
			if (elapsed >= MAX_RECORD_SECONDS && !finishedRef.current) void finish("done");
		}, 250);
		return () => window.clearInterval(timer);
	}, [finish]);

	return (
		<div className="flex h-9 items-center gap-2 px-1" data-testid="phone-recording">
			<span className="size-2.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden="true" />
			<span className="text-sm tabular-nums text-muted-foreground" aria-live="off">{clock(seconds)}</span>
			<Button type="button" variant="ghost" size="sm" onClick={() => void finish("cancel")}>
				Cancel
			</Button>
			<Button type="button" size="sm" onClick={() => void finish("done")}>
				Send
			</Button>
		</div>
	);
}
