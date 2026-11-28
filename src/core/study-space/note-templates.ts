/**
 * FIX B2 — built-in note templates and the pure renderer used by the Files
 * panel's "New note from template" menu. A user template is any `{ id, label,
 * markdown }` entry the caller supplies from its own templates folder.
 */
export interface NoteTemplate {
	id: string;
	label: string;
	description: string;
	markdown: string;
}

export const BUILTIN_TEMPLATES: readonly NoteTemplate[] = [
	{
		id: "daily", label: "Daily note", description: "A page for today's work",
		markdown: [
		"# {{date}}",
		"",
		"## Focus",
		"- [ ] ",
		"",
		"## Notes",
		"",
		"## Follow-ups",
		"- [ ] ",
		].join("\n"),
	},
	{
		id: "meeting", label: "Meeting", description: "Agenda, notes and action items",
		markdown: [
		"# Meeting — {{date}}",
		"",
		"## Attendees",
		"",
		"## Agenda",
		"- ",
		"",
		"## Notes",
		"",
		"## Decisions",
		"- ",
		"",
		"## Action items",
		"- [ ] ",
		].join("\n"),
	},
	{
		id: "concept", label: "Concept", description: "Definition, ideas and questions",
		markdown: [
		"# {{title}}",
		"",
		"## Definition",
		"",
		"## Key ideas",
		"- ",
		"",
		"## Examples",
		"",
		"## Open questions",
		"- [ ] ",
		].join("\n"),
	},
];

/** Fill `{{date}}` (YYYY-MM-DD) and `{{title}}` in a template. */
export function renderTemplate(template: NoteTemplate, now: Date = new Date(), title = ""): string {
	const date = now.toISOString().slice(0, 10);
	return template.markdown.replace(/\{\{date\}\}/g, date).replace(/\{\{title\}\}/g, title || "Untitled");
}

export const templateById = (id: string, templates: readonly NoteTemplate[] = BUILTIN_TEMPLATES): NoteTemplate | undefined =>
	templates.find((entry) => entry.id === id);
