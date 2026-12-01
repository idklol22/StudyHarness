/** Entry-point target for "New chat here": the Workspace route (prerendered), pre-scoped by query. */
export function workspaceChatHref(subjectId: string, topicId?: string): string {
	const q = new URLSearchParams({ chat: subjectId });
	if (topicId) q.set("topic", topicId);
	return `/workspace?${q}`;
}
