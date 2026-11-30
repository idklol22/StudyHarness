/**
 * T88 / 02-T161 — the pure left column of the subject page: map above, then progress, then the optional
 * topic tree. The map gets a 280px floor so the progress card, the tree and both Pick up rows stay fully
 * painted; when the viewport is too short, the page-level scroll takes over.
 * Narrow screens keep the existing fixed-height map and full-width column.
 */
export function SubjectPageLeftColumn(props: { map: React.ReactNode; progress: React.ReactNode; tree?: React.ReactNode }): React.JSX.Element {
	return (
		<div data-testid="subject-left-column" className="flex w-[440px] min-w-0 shrink-0 flex-col gap-3 max-lg:w-full">
			<div data-testid="subject-map-card" className="relative min-h-[280px] flex-1 overflow-hidden rounded-lg border bg-card max-lg:h-[320px] max-lg:flex-none">
				{props.map}
			</div>
			<div data-testid="subject-progress-card" className="shrink-0 rounded-lg border bg-card p-4">
				{props.progress}
			</div>
			{props.tree && (
				<div data-testid="subject-tree-card" className="max-h-[220px] shrink-0 overflow-y-auto rounded-lg border bg-card p-3">
					{props.tree}
				</div>
			)}
		</div>
	);
}
