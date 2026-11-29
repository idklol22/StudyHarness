/**
 * GET /api/note-attachments — every note image stored on this device, for the
 * Markdown editor's attachment picker. The URL is the same one a paste returns,
 * so a picked image can be inserted straight into note source.
 */
import { study } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ attachments: study.noteAttachments() });
}
