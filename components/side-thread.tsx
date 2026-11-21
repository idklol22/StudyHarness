"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { ArrowRight, Camera, Columns3, CornerDownLeft, GripVertical, MessageCircleQuestion, Mic, Minus, Paperclip, Pin, PinOff, Square, X } from "lucide-react";
import { actionForBinding, collectCitations, eventBinding, fallbackProviderLabel, initialFollowUpFrame, SIDE_QUOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, windowFocusClass, type ChatSettings, type TextSelector, type TutorCitation } from "@/src/core";
import { prettyModel } from "@/components/usage-format";
import { cn } from "@/lib/utils";
import { rmsToMeter, type DictationPhase } from "./dictation";
import { CitationActionsContext } from "./citation-chip";
import { MessageResponse } from "./ai-elements/message";
import { SubmittedImages } from "./submitted-images";
import { ImageAttachments, useImageAttachments } from "./image-attachments";
import { canCaptureScreen, captureScreenFrame } from "./screen-capture";
import { ScreenCropOverlay } from "./screen-crop";
import { isImageFile } from "@/src/core/chat-images";
import { BrailleSpinner } from "./braille-spinner";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { resizeSideThread, type SideThreadFrame, type SideThreadResizeEdge, type SideThreadViewport } from "./side-thread-float";
import { SelectionToolbar, type SelectionAction } from "./selection-toolbar";
import type { SidePassage, SideThreadAnchor, SideThreadOpenArgs, SideThreadState } from "./use-side-thread";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { SideThreadModelPicker } from "./side-thread-model-picker";

/** Ask always opens the selected teaching segment's ONE conversation. Cite
 * is an independent action that inserts a chip into the main/thinking field. */
export function createSideQuestionActions({ open }: { open: (args: SideThreadOpenArgs) => void }): SelectionAction[] {
	return [{
		id: "side-ask", label: "Ask follow-up", ariaLabel: "Ask a follow-up about this selection", icon: MessageCircleQuestion, visible: () => true,
		disabledLabel: (capture) => capture.selector.text.length > SIDE_QUOTE_MAX_CHARS ? "Shorten selection" : null,
		onSelect: (capture) => {
			const { text, start, end, prefix, suffix } = capture.selector;
			open({ anchor: { kind: "range", range: capture.range.cloneRange() }, passage: {
				text, sourceMessageId: capture.messageId, selector: { start, end, prefix, suffix },
			} });
			return true;
		},
	}];
}
/** Selecting text inside a follow-up answer can branch a nested follow-up.
 *  Offered only while the thread is shallower than the depth cap; the server
 *  independently rejects a fourth level. */
export function createNestedFollowUpAction({ openNested, threadId, depth }: {
	openNested: (parentThreadId: string, passage: SidePassage, anchor: SideThreadAnchor) => void;
	threadId: string;
	depth: number;
}): SelectionAction[] {
	if (depth >= 3) return [];
	return [{
		id: "side-nested-follow-up", label: "Follow up", ariaLabel: "Ask a nested follow-up about this passage",
		icon: MessageCircleQuestion, testId: "side-nested-follow-up", visible: () => true,
		onSelect: (capture) => {
			const { text, start, end, prefix, suffix } = capture.selector;
			openNested(threadId, { text, sourceMessageId: capture.messageId, selector: { start, end, prefix, suffix }, parentThreadId: threadId },
				{ kind: "range", range: capture.range.cloneRange() });
			return true;
		},
	}];
}
export function sideThreadPlaceholder(state: SideThreadState): string {
	return state.pendingPassage ? "Ask about this passage…" : state.messages.length ? "Ask a follow-up…" : "Ask a side question…";
}
export interface SideThreadHandlers {
	dictation?: { phase: DictationPhase; active: boolean; blocked: boolean; error: string | null; levelRef?: { current: number }; toggle: () => void; finish: () => Promise<void> };
	readDraft?: () => string;
	draft?: string;
	onDraftChange?: (text: string) => void;
	onAsk: (question: string, retry?: boolean, images?: readonly Readonly<ImageContent>[]) => Promise<boolean>;
	onStop: () => void;
	onExpand: () => void;
	onFloat: () => void;
	onClose: () => void;
	onCurrentStep?: () => void;
	/** The header picker's choice for this follow-up thread. */
	onModelChange?: (model?: ChatSettings["model"]) => void;
}
function Passage({ text, chatId, sourceMessageId, selector, citation: savedCitation, parentThreadId }: { text: string; chatId?: string; sourceMessageId?: string; selector?: Omit<TextSelector, "text">; citation?: TutorCitation; parentThreadId?: string }) {
	const actions = useContext(CitationActionsContext);
	const quote = <blockquote className="line-clamp-3 border-l-2 border-border pl-2 text-xs italic text-muted-foreground">{text}</blockquote>;
	// A nested quote has no native source message: never offer a link to one.
	if (parentThreadId || !actions?.openSource || (!savedCitation && (!chatId || !sourceMessageId))) return quote;
	const citation: TutorCitation = savedCitation ?? { version: 1, chatId: chatId!, messageId: sourceMessageId!, text,
		...(selector ?? { start: 0, end: text.length, prefix: "", suffix: "" }) };
	return <button type="button" data-testid="side-passage-link" aria-label="Show the quoted tutor text" title="Show in the lesson"
		className="cursor-pointer rounded-sm text-left hover:bg-accent/50" onClick={(event) => actions.openSource!(citation, event.currentTarget)}>{quote}</button>;
}

/** Sample locally: microphone frames must not rerender the chat/composer. */
function SideInputMeter({ levelRef }: { levelRef?: { current: number } }) {
	const [level, setLevel] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => setLevel(rmsToMeter(levelRef?.current ?? 0)), 60);
		return () => clearInterval(timer);
	}, [levelRef]);
	return <span data-testid="side-input-meter" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}
		className="flex h-4 items-center gap-px text-error">
		{[0.6, 1, 0.6].map((scale, index) => <span key={index} aria-hidden="true" className="w-0.5 rounded-full bg-current transition-[height] duration-75 motion-reduce:transition-none" style={{ height: 2 + 12 * scale * level }} />)}
	</span>;
}

/** #451's companion body, rendering the durable raw messages supplied by
 * #487's service. There is no sharing toggle, generated note, or deletion. */
export function SideThreadBody({ state, chatId, draft, readDraft, dictation, onDraftChange, onAsk, onStop, onExpand, onFloat, onClose, onCurrentStep, onModelChange, onDragStart,
	onCollapse, onArrange, arranged, depth, openNested, showSource }: {
	state: SideThreadState; chatId?: string; onDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
	/** Window-only controls; absent in the docked panel. */
	onCollapse?: () => void;
	onArrange?: () => void;
	arranged?: boolean;
	depth?: number;
	openNested?: (parentThreadId: string, passage: SidePassage, anchor: SideThreadAnchor) => void;
	/** T29: the floating window's title bar gets a "↥ source" shortcut. */
	showSource?: boolean;
} & SideThreadHandlers) {
	const controller = useOptionalInteractionLayers();
	const actions = useContext(CitationActionsContext);
	const [question, setQuestion] = useState(draft || state.failedQuestion || "");
	const draftRef = useRef(question);
	const draftWriter = useRef(onDraftChange); draftWriter.current = onDraftChange;
	const changeDraft = (text: string) => { draftRef.current = text; setQuestion(text); draftWriter.current?.(text); };
	useEffect(() => {
		if (state.failedQuestion && !draftRef.current.trim()) {
			draftRef.current = state.failedQuestion; setQuestion(state.failedQuestion); draftWriter.current?.(state.failedQuestion);
		}
	}, [state.failedQuestion]);
	useLayoutEffect(() => {
		if (draft !== undefined && draft !== draftRef.current) { draftRef.current = draft; setQuestion(draft); }
	}, [draft]);
	const attachments = useImageAttachments();
	const imageInputRef = useRef<HTMLInputElement>(null);
	const [cropSource, setCropSource] = useState<string | null>(null);
	const [captureError, setCaptureError] = useState("");
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
	useEffect(() => { setScrollEl(scrollRef.current); }, []);
	const nestedActions = useMemo(() => openNested ? createNestedFollowUpAction({ openNested, threadId: state.threadId, depth: depth ?? 1 }) : [],
		[openNested, state.threadId, depth]);
	useEffect(() => { if (isInteractionScopeEligible(inputRef.current, controller)) inputRef.current?.focus({ preventScroll: true }); }, [state.mode, controller]);
	useEffect(() => {
		const scroll = scrollRef.current;
		if (scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 160) scroll.scrollTop = scroll.scrollHeight;
	}, [state.messages, state.streamText]);
	const submit = async () => {
		if (state.answering || !isInteractionScopeEligible(inputRef.current, controller)) return;
		if (dictation?.active) await dictation.finish();
		if (!isInteractionScopeEligible(inputRef.current, controller)) return;
		// A dictation flush updates the saved draft synchronously, before
		// React commits its new prop. Never submit the pre-flush local text.
		const sent = readDraft?.() ?? draftRef.current;
		const sentImages = attachments.imagesRef.current.map(image => ({ ...image }));
		if (!sent.trim() && !sentImages.length) return;
		if (await onAsk(sent, false, sentImages) && (readDraft?.() ?? draftRef.current) === sent) {
			changeDraft("");
			attachments.clear();
		}
	};
	const addImageFiles = (files: readonly File[]) => { void attachments.add(files); };
	const takeScreenshot = async () => {
		setCaptureError("");
		try { setCropSource(await captureScreenFrame()); }
		catch (error) { setCaptureError(error instanceof Error ? error.message : "Could not capture the screen."); }
	};
	const last = state.messages.at(-1);
	const openSource = actions?.openSource;
	// A nested follow-up quotes a helper answer, not a message in the chat, so
	// it has no native source to scroll to (same rule as `Passage` above).
	const sourceMessageId = state.pendingPassage?.sourceMessageId ?? state.segmentId;
	const sourceCitation: TutorCitation | undefined = showSource && openSource && chatId && sourceMessageId && !state.pendingPassage?.parentThreadId
		? { version: 1, chatId, messageId: sourceMessageId, text: state.pendingPassage?.text ?? "",
			start: 0, end: state.pendingPassage?.text.length ?? 0, prefix: "", suffix: "" }
		: undefined;
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="side-thread" onKeyDown={(event) => {
				if (!isInteractionScopeEligible(event.currentTarget, controller)) return;
				if (dictation && actionForBinding(eventBinding(event.nativeEvent)) === "toggle-dictation") {
					event.preventDefault(); event.stopPropagation(); dictation.toggle();
				} else if (event.key === "Enter") {
					// This companion owns its controls even when docked. Preserve
					// native button activation, but never submit the main question.
					event.stopPropagation();
				}
			}}>
			<div className={`flex items-center gap-1.5 ${onDragStart ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""}`}
				data-testid="side-thread-header" onPointerDown={onDragStart}>
				{onDragStart && <GripVertical aria-hidden="true" className="-ml-1 size-3.5 text-muted-foreground" />}
				<MessageCircleQuestion aria-hidden="true" className="size-3.5 text-muted-foreground" />
				<span className="flex-1 font-ui text-xs text-muted-foreground">Follow-up</span>
				{sourceCitation && <button type="button" data-testid="side-show-source" aria-label="Scroll to source message" title="Show source in chat"
					className="rounded px-1 font-ui text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
					onClick={(event) => openSource!(sourceCitation, event.currentTarget)}>↥ source</button>}
				<SideThreadModelPicker model={state.model} onPick={(next) => onModelChange?.(next)} disabled={state.answering} />
				{onCollapse && <Button type="button" size="icon-xs" variant="ghost" data-testid="side-collapse" aria-label="Collapse follow-up" title="Collapse follow-up"
					className="h-[22px] text-muted-foreground hover:bg-accent hover:text-foreground" onClick={onCollapse}><Minus aria-hidden="true" /></Button>}
				{onArrange && <Button type="button" size="icon-xs" variant="ghost" data-testid="side-arrange" aria-label="Arrange follow-up windows"
					title={arranged ? "Restore follow-up windows" : "Arrange follow-up windows"} aria-pressed={arranged === true}
					className="h-[22px] text-muted-foreground hover:bg-accent hover:text-foreground" onClick={onArrange}><Columns3 aria-hidden="true" /></Button>}
				<Button type="button" size="icon-xs" variant="ghost" aria-label={state.mode === "popover" ? "Dock side conversation" : "Float side conversation"}
					title={state.mode === "popover" ? "Pin to side" : "Unpin to float"} onClick={state.mode === "popover" ? onExpand : onFloat}
					className="h-[22px] text-muted-foreground hover:bg-accent hover:text-foreground">
					{state.mode === "popover" ? <Pin aria-hidden="true" /> : <PinOff aria-hidden="true" />}
				</Button>
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Close side conversation" title="Close" onClick={onClose}
					className="h-[22px] text-muted-foreground hover:bg-accent hover:text-foreground"><X aria-hidden="true" /></Button>
			</div>
			<div ref={scrollRef} data-side-scroll="" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto font-prose">
				{state.messages.map((message) => (
					<div key={message.id} data-testid={message.role === "user" ? "side-learner-message" : "side-helper-message"} data-source-message-id={message.id} className={message.role === "user" ? "ml-auto flex w-fit max-w-[70%] flex-col gap-1.5 rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]" : "flex flex-col gap-1.5 text-sm"}>
						{message.quotes?.map((quote, index) => <Passage key={index} text={quote} citation={collectCitations(message.quoteCitations?.[index] ?? "")[0]?.citation} />)}
						{message.role === "user" ? <p className="whitespace-pre-wrap font-medium">{message.text}</p> : <>
							{message.role === "assistant" && (message.model || message.lhFallback === "openrouter" || message.via) && <span className="flex flex-wrap items-baseline gap-1">{message.model && <span data-testid="side-model-label" title={message.model} className="font-ui text-[11px] leading-[1.4] text-muted-foreground">{prettyModel(message.model!, true)}</span>}
							{message.lhFallback === "openrouter" && <span data-testid="side-fallback-label" className="font-ui text-[11px] leading-4 text-muted-foreground">via OpenRouter fallback</span>}
							{message.via && <span data-testid="side-via-fallback-label" title={`served by ${message.via} after fallback`} className="font-ui text-[11px] leading-[1.4] text-muted-foreground">via {fallbackProviderLabel(message.via)} fallback</span>}</span>}
							<MessageResponse>{message.text}</MessageResponse>
						</>}
						{message.role === "user" && <SubmittedImages images={message.images} />}
						{message.stopped && <span className="font-ui text-xs text-muted-foreground">Stopped</span>}
						{message.error && <span role="alert" className="text-xs text-destructive">{message.error}</span>}
					</div>
				))}
				{state.answering && <div data-testid="side-streaming-answer" className="text-sm">
					{state.streamText ? <MessageResponse>{state.streamText}</MessageResponse> : <BrailleSpinner label="Answering" />}
				</div>}
				{state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
				{!state.answering && (last?.role === "user" || (last?.role === "assistant" && last.error !== undefined)) && (
					<button type="button" className="self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={() => void onAsk("", true)}>Retry answer</button>
				)}
			</div>
			<div className="flex flex-col gap-1.5 font-prose">
				{onCurrentStep && <button type="button" data-testid="side-current-step" className="flex items-center gap-1.5 self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={onCurrentStep}>
					Go to current step <ArrowRight aria-hidden="true" className="size-3.5" />
				</button>}
				{state.pendingPassage && <Passage text={state.pendingPassage.text} chatId={chatId} sourceMessageId={state.pendingPassage.sourceMessageId} selector={state.pendingPassage.selector} parentThreadId={state.pendingPassage.parentThreadId} />}
				{dictation?.error && <p role="alert" className="font-ui text-xs text-destructive">{dictation.error}</p>}
				{captureError && <p role="alert" className="font-ui text-xs text-destructive">{captureError}</p>}
				<ImageAttachments images={attachments.images} onRemove={attachments.remove} error={attachments.error} />
				<div className="flex items-end gap-1.5">
					<input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
						data-testid="side-image-input" aria-label="Attach images"
						onChange={(event) => {
							addImageFiles(Array.from(event.currentTarget.files ?? []));
							event.currentTarget.value = "";
						}} />
					<button type="button" data-testid="side-attach-image" aria-label="Attach images to follow-up" title="Attach images"
						onClick={() => imageInputRef.current?.click()}
						className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						<Paperclip aria-hidden="true" className="size-3.5" />
					</button>
					{canCaptureScreen() && <button type="button" data-testid="side-screenshot" aria-label="Screenshot" title="Screenshot"
						onClick={() => { void takeScreenshot(); }}
						className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						<Camera aria-hidden="true" className="size-3.5" />
					</button>}
					<div data-testid="side-composer-surface" className="relative min-w-0 flex-1 rounded-[10px] border bg-card focus-within:border-primary/50"
						onDragOver={(event) => { if (Array.from(event.dataTransfer.types).includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }}
						onDrop={(event) => {
							const pictures = Array.from(event.dataTransfer.files).filter(isImageFile);
							if (!pictures.length) return;
							event.preventDefault(); event.stopPropagation(); addImageFiles(pictures);
						}}>
					<Textarea ref={inputRef} aria-label="Side question" data-testid="side-thread-input" className="min-h-9 resize-none border-0 bg-transparent pr-14 font-prose text-sm shadow-none focus-visible:ring-0 dark:bg-transparent" rows={1}
						value={question} maxLength={SIDE_QUESTION_MAX_CHARS} placeholder={sideThreadPlaceholder(state)} onChange={(event) => changeDraft(event.target.value)}
						onPaste={(event) => {
							const pictures = Array.from(event.clipboardData.files).filter(isImageFile);
							if (!pictures.length) return;
							if (!event.clipboardData.getData("text/plain")) event.preventDefault();
							addImageFiles(pictures);
						}}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing || !isInteractionScopeEligible(inputRef.current, controller)) return;
							if (event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey)) { event.preventDefault(); event.stopPropagation(); void submit(); }
							else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
						}} />
					{dictation && <div className="absolute right-1 bottom-1 flex h-7 items-center gap-1">
						{dictation.phase === "recording" && <SideInputMeter levelRef={dictation.levelRef} />}
						<button type="button" data-testid="side-dictation-toggle"
						aria-label={dictation.active ? "Stop side dictation" : "Start side dictation"} aria-pressed={dictation.active}
						title={dictation.error ?? (dictation.active ? "Stop side dictation" : "Dictate side question")}
						disabled={dictation.blocked || dictation.phase === "stopping"} onClick={dictation.toggle}
						className={`flex size-7 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${dictation.active ? "bg-error/15 text-error" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
						<Mic aria-hidden="true" className="size-3.5" />
					</button></div>}
					</div>
					<button type="button" aria-label={state.answering ? "Stop side answer" : "Send side question"}
						disabled={!state.answering && !question.trim() && !attachments.images.length && !dictation?.active} onClick={state.answering ? onStop : () => void submit()}
						className={`flex size-9 shrink-0 items-center justify-center rounded-[10px] transition-colors ${state.answering ? "bg-secondary text-foreground hover:bg-accent" : "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40"}`}>
						{state.answering ? <Square aria-hidden="true" className="size-4" /> : <CornerDownLeft aria-hidden="true" className="size-5" />}
					</button>
				</div>
			</div>
			{/* Scoped to this window's scroll area: selecting an answer here can
			    branch a nested follow-up, never touch teacher prose. */}
			<SelectionToolbar viewport={scrollEl} actions={nestedActions} zClass="z-[70]" />
			{cropSource && <ScreenCropOverlay src={cropSource}
				onCancel={() => setCropSource(null)}
				onConfirm={(image) => { attachments.addContent(image); setCropSource(null); }} />}
		</div>
	);
}

function anchorRect(anchor: SideThreadAnchor, composer: () => HTMLElement | null) {
	if (anchor.kind === "range") {
		const lines = Array.from(anchor.range.getClientRects()).filter((rect) => rect.width || rect.height);
		if (lines.length) return lines.at(-1)!;
	}
	const element = anchor.kind === "element" ? anchor.element : composer()?.closest('[data-testid="composer"]')?.parentElement ?? composer();
	return element?.isConnected ? element.getBoundingClientRect() : new DOMRect(Math.max(8, window.innerWidth - 440), 80, 400, 0);
}

function sideThreadViewport(): SideThreadViewport {
	const viewport: SideThreadViewport = { width: window.innerWidth, height: window.innerHeight };
	const root = document.documentElement;
	if (root.classList.contains("lh-electron") && root.dataset.lhPlatform === "darwin") {
		const css = getComputedStyle(root);
		const zoom = Number.parseFloat(css.getPropertyValue("--lh-zoom")) || 1;
		const width = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-width")) / zoom;
		const height = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-height")) / zoom;
		if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) viewport.trafficLights = { width, height };
	}
	return viewport;
}

const RESIZE_HANDLES: { edge: SideThreadResizeEdge; className: string }[] = [
	{ edge: "n", className: "inset-x-3 top-0 h-3 cursor-ns-resize" },
	{ edge: "s", className: "inset-x-3 bottom-0 h-3 cursor-ns-resize" },
	{ edge: "w", className: "inset-y-3 left-0 w-3 cursor-ew-resize" },
	{ edge: "e", className: "inset-y-3 right-0 w-3 cursor-ew-resize" },
	{ edge: "nw", className: "left-0 top-0 size-3 cursor-nwse-resize" },
	{ edge: "ne", className: "right-0 top-0 size-3 cursor-nesw-resize" },
	{ edge: "sw", className: "bottom-0 left-0 size-3 cursor-nesw-resize" },
	{ edge: "se", className: "bottom-0 right-0 size-3 cursor-nwse-resize" },
];

/**
 * T27 shared floating shell. One fixed-frame chrome for every floating window
 * in the workspace — follow-ups (`SideThreadPopover`), reader items and chats —
 * so a follow-up pulled out of a column looks exactly like one that was never
 * docked. The eight border/corner handles and the focus outline live here
 * once; callers only supply content and a resize callback. Docked windows
 * borrow the same title typography through `SideThreadBody`.
 */
export function FloatWindowShell({ boxRef, frame, focused, testId, zIndex, style, opacity = 1, className, children, onFocus, onFocusCapture, onPointerDown, onPointerEnter, onPointerLeave, onBlurCapture, onResize, ariaLabel }: {
	boxRef: React.Ref<HTMLDivElement>;
	frame: SideThreadFrame | null;
	focused?: boolean;
	testId?: string;
	zIndex?: number;
	style?: React.CSSProperties;
	/** T52: computed idle opacity for the floating window root (default 1).
	 *  Opacity is never a focus indicator — the accent ring stays separate. */
	opacity?: number;
	className?: string;
	children: ReactNode;
	/** Raise/z-order handler (also the pointerdown fallback). */
	onFocus?: () => void;
	/** T52: keyboard focus entered this shell (tracked separately from raising). */
	onFocusCapture?: () => void;
	onPointerDown?: () => void;
	/** T42: opt-in focus-follows-mouse, wired by the workspace only. */
	onPointerEnter?: () => void;
	/** T52: clear the hovered-float id when the pointer leaves the shell. */
	onPointerLeave?: () => void;
	/** T52: clear the keyboard-float id when focus leaves the shell. */
	onBlurCapture?: () => void;
	onResize: (event: React.PointerEvent<HTMLElement>, edge: SideThreadResizeEdge) => void;
	ariaLabel?: string;
}) {
	return <div ref={boxRef} role="dialog" aria-label={ariaLabel ?? "Floating window"} data-testid={testId} data-focused={focused === true}
		onPointerDown={onPointerDown ?? onFocus} onFocusCapture={onFocusCapture ?? onFocus} onBlurCapture={onBlurCapture} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}
		style={{ position: "fixed", zIndex: zIndex ?? (focused ? 61 : 60), opacity, ...(frame ? { left: frame.x, top: frame.y, width: frame.width, height: frame.height } : {}), ...style }}
		className={cn("lh-no-drag lh-float-fade flex min-h-[120px] min-w-[200px] flex-col overflow-hidden rounded-lg border border-border bg-card p-3 text-sm shadow-lg",
			windowFocusClass(focused === true), className)}>
		{children}
		{RESIZE_HANDLES.map(({ edge, className }) => <div key={edge} aria-hidden="true" data-side-resize={edge}
			data-testid={edge === "s" ? "side-thread-resize" : `side-thread-resize-${edge}`}
			className={`absolute touch-none ${className}`}
			onPointerDown={(event) => onResize(event, edge)} />)}
	</div>;
}

/** Opens once from #451's anchor, then owns its frame: all eight borders/
 * corners resize the floating window without changing the dock, and chat
 * scrolling never moves it (T29). Render as native session content, not a
 * body portal: whole-session surfaces must cover/inactivate this companion
 * without closing it or losing its draft. */
export function SideThreadPopover({ state, chatId, composer, frame: externalFrame, onFrame, focused, arranged, depth, openNested, onCollapse, onArrange, onFocus, onFocusCapture, onPointerEnter, onPointerLeave, onBlurCapture, opacity, onActiveChange, onDragStart: externalDrag, ...handlers }: {
	state: SideThreadState; chatId: string; composer: () => HTMLElement | null;
	/** Managed by the multi-window hook: cascaded, dragged or arranged. Absent
	 *  on the first window, which uses the original anchored placement. */
	frame?: SideThreadFrame | null;
	onFrame?: (frame: SideThreadFrame) => void;
	focused?: boolean;
	arranged?: boolean;
	depth?: number;
	openNested?: (parentThreadId: string, passage: SidePassage, anchor: SideThreadAnchor) => void;
	onCollapse?: () => void;
	onArrange?: () => void;
	onFocus?: () => void;
	/** T52: keyboard focus entered this follow-up (tracked separately from raising). */
	onFocusCapture?: () => void;
	/** T42: forwarded to the shell root for opt-in focus-follows-mouse. */
	onPointerEnter?: () => void;
	/** T52: forwarded to clear the hovered-float id on pointer leave. */
	onPointerLeave?: () => void;
	/** T52: forwarded to clear the keyboard-float id on blur. */
	onBlurCapture?: () => void;
	/** T52: computed idle opacity (default 1 in the shell). */
	opacity?: number;
	/** T52: report the start/end of a local resize so the workspace can hold
	 *  this float opaque for the whole gesture (including all eight handles). */
	onActiveChange?: (active: boolean) => void;
	/** T27: the workspace supplies its snap-aware drag for floating windows. */
	onDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
} & SideThreadHandlers) {
	const controller = useOptionalInteractionLayers();
	const boxRef = useRef<HTMLDivElement>(null);
	const [activeFrame, setActiveFrame] = useState<SideThreadFrame | null>(externalFrame ?? null);
	const frameRef = useRef(activeFrame); frameRef.current = activeFrame;
	const stateRef = useRef(state); stateRef.current = state;
	const onFrameRef = useRef(onFrame); onFrameRef.current = onFrame;
	const report = useCallback((next: SideThreadFrame) => { setActiveFrame(next); onFrameRef.current?.(next); }, []);
	useEffect(() => {
		if (externalFrame && (externalFrame.x !== frameRef.current?.x || externalFrame.y !== frameRef.current?.y ||
			externalFrame.width !== frameRef.current?.width || externalFrame.height !== frameRef.current?.height)) setActiveFrame(externalFrame);
	}, [externalFrame?.x, externalFrame?.y, externalFrame?.width, externalFrame?.height]);
	// T29: measure the anchor ONCE, when the window opens. Its rect is never
	// consulted again — no scroll listener, no anchor tracking — so scrolling
	// the main chat cannot drag an open follow-up away. A frame supplied by
	// the multi-window hook (T27) is already owned and needs no anchoring.
	useLayoutEffect(() => {
		if (frameRef.current || !boxRef.current) return;
		const rect = anchorRect(stateRef.current.anchor, composer);
		report(initialFollowUpFrame(rect, sideThreadViewport()));
	}, [composer, report]);
	// T34: no window.resize clamp for an already-placed frame. A
	// workspace-owned frame (and an anchored one after its single T29
	// placement) is persisted exactly as dropped/resized, even when it is
	// larger than the viewport or partly off-screen.
	const placed = activeFrame !== null;
	useEffect(() => {
		if (placed && isInteractionScopeEligible(boxRef.current, controller)) boxRef.current?.querySelector<HTMLElement>('[data-testid="side-thread-input"]')?.focus({ preventScroll: true });
	}, [placed, controller]);
	// Resize is the only local frame writer left: the workspace owns the
	// single snap-aware drag path (passed in as `onDragStart`), so this shell
	// no longer tracks a header gesture of its own.
	const startResize = (event: React.PointerEvent<HTMLElement>, edge: SideThreadResizeEdge) => {
		if (event.button !== 0 || !boxRef.current) return;
		event.preventDefault();
		const rect = boxRef.current.getBoundingClientRect();
		const start: SideThreadFrame = frameRef.current ?? { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
		const origin = { x: event.clientX, y: event.clientY };
		report(start);
		const handle = event.currentTarget;
		handle.setPointerCapture(event.pointerId);
		// T52: mark this float active for the whole gesture so it stays opaque
		// even if the pointer leaves the frame (hover is not enough). Cleared on
		// pointerup AND pointercancel; the resize math is untouched.
		onActiveChange?.(true);
		const onMove = (move: PointerEvent) => report(resizeSideThread(start, edge,
			{ x: move.clientX - origin.x, y: move.clientY - origin.y }, sideThreadViewport()));
		const end = () => {
			handle.removeEventListener("pointermove", onMove);
			handle.removeEventListener("pointerup", end);
			handle.removeEventListener("pointercancel", end);
			onActiveChange?.(false);
		};
		handle.addEventListener("pointermove", onMove);
		handle.addEventListener("pointerup", end);
		handle.addEventListener("pointercancel", end);
	};
	// The window is hidden only for the instant before its one-time frame is
	// measured; after that its pixel frame is the single source of truth.
	const style: React.CSSProperties = activeFrame ? {} : { left: 0, top: 0, visibility: "hidden" };
	return <FloatWindowShell boxRef={boxRef} frame={activeFrame} focused={focused} testId="side-thread-popover" opacity={opacity}
		ariaLabel="Follow-up" style={style} onFocus={onFocus} onFocusCapture={onFocusCapture} onBlurCapture={onBlurCapture}
		onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} onResize={startResize}>
		<SideThreadBody key={state.threadId} state={state} chatId={chatId} {...handlers} onDragStart={externalDrag}
			onCollapse={onCollapse} onArrange={onArrange} arranged={arranged} depth={depth} openNested={openNested} showSource />
	</FloatWindowShell>;
}
export function SideThreadPanel({ children }: { children: ReactNode }) {
	return <aside aria-label="Follow-up" data-testid="side-thread-panel" className="flex w-[22rem] shrink-0 flex-col border-l border-border bg-background p-3">{children}</aside>;
}
