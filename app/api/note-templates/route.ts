/**
 * GET /api/note-templates — user-authored Markdown templates from
 * `<notes>/templates/*.md`. Built-in templates are supplied by the client;
 * this route only adds the user's own. Frontmatter supplies label/description;
 * the body is the template's Markdown.
 */
import { study } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ templates: study.userTemplates() });
}
