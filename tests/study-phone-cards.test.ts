/** T133: phone media cards keep the existing grid rules but show media-shaped states and dates. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { subjectFileCards } from "../src/core/study/subject-files.ts";
import { emptyLibrary, type Library, type Material } from "../src/core/study/model.ts";

const SHA_IMAGE = "a".repeat(64);
const SHA_AUDIO = "b".repeat(64);
const SHA_PDF = "c".repeat(64);

const material = (over: Partial<Material> & Pick<Material, "id" | "sha256" | "fileName">): Material => ({
	pageCount: 10,
	bytes: 100,
	scope: { subjectId: "sub_1" },
	addedAt: "2026-11-27T09:30:00Z",
	...over,
});

const library = (materials: readonly Material[]): Library => ({
	...emptyLibrary(),
	subjects: [{ id: "sub_1", name: "Subject 1", createdAt: "2026-11-01T00:00:00Z", context: "" }],
	materials: [...materials],
});

it("phone media gets duration/image states, a subject-scoped served URL and a date in pp", () => {
	const audio = material({
		id: "m_aud", sha256: SHA_AUDIO, fileName: "voice.m4a", pageCount: 1,
		phone: { mime: "audio/mp4", durationSec: 42.4, messageId: "msg_1", sentAt: "2026-11-27T09:30:00Z" },
	});
	const image = material({
		id: "m_img", sha256: SHA_IMAGE, fileName: "photo.png", pageCount: 1,
		phone: { mime: "image/png", messageId: "msg_2", sentAt: "2026-11-27T09:30:00Z" },
	});
	const cards = subjectFileCards(library([audio, image]), [audio, image], []);

	const audioCard = cards.find((c) => c.id === "m_aud")!;
	assert.equal(audioCard.state, "42s");
	assert.equal(audioCard.tone, "muted");
	assert.equal(audioCard.pp, "27 Nov");
	assert.equal(audioCard.mediaKind, "audio");
	assert.equal(audioCard.mediaSrc, `/api/study/subjects/sub_1/files/${SHA_AUDIO}`);

	const imageCard = cards.find((c) => c.id === "m_img")!;
	assert.equal(imageCard.state, "Image");
	assert.equal(imageCard.tone, "muted");
	assert.equal(imageCard.pp, "27 Nov");
	assert.equal(imageCard.mediaKind, "image");
	assert.equal(imageCard.mediaSrc, `/api/study/subjects/sub_1/files/${SHA_IMAGE}`);
});

it("PDF and note cards keep their original states", () => {
	const pdf = material({ id: "m_pdf", sha256: SHA_PDF, fileName: "slides.pdf" });
	const note = material({ id: "m_note", sha256: "d".repeat(64), fileName: "note.md", kind: "text", pageCount: 3 });
	const cards = subjectFileCards(library([pdf, note]), [pdf, note], []);
	assert.equal(cards.find((c) => c.id === "m_pdf")?.state, "Not opened");
	assert.equal(cards.find((c) => c.id === "m_note")?.state, "Note");
	assert.equal(cards.find((c) => c.id === "m_note")?.mediaKind, undefined);
});
