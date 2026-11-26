"use client";

/**
 * The centered New chat dialog. The composer inside is the existing home
 * dock in `embedded` mode — one send path, one model guard, one setup flow.
 * HostDialog owns Escape/backdrop dismissal and focus restoration.
 */

import { HostDialog } from "@/components/host-dialog";
import { Home } from "@/components/home";

export function NewChatDialog({
	initialConfigured,
	rendering,
	open,
	onClose,
}: {
	initialConfigured: boolean;
	rendering?: boolean;
	open: boolean;
	onClose: () => void;
}) {
	return (
		<HostDialog
			open={open}
			aria-label="New chat"
			onClose={() => { onClose(); return "closed"; }}
			backdropProps={{
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80",
				"data-testid": "new-chat-dialog",
			}}
			frame={(
				<div
					data-testid="new-chat-frame"
					className="w-[640px] max-w-[90vw] rounded-md border border-border bg-card p-4 shadow-xl"
					onClick={(event) => event.stopPropagation()}
				/>
			)}
		>
			<Home
				initialConfigured={initialConfigured}
				rendering={rendering}
				embedded
				onStarted={onClose}
			/>
		</HostDialog>
	);
}
