"use strict";

/**
 * Proof that an upload actually started its topics/understanding job.
 *
 * A `pending` digest (or a `failed` one) on its own is NOT proof: the job can
 * die before doing any work and leave exactly that record. Either the live
 * activity feed shows a real step for the uploaded file, or the durable digest
 * reached `done`. Kept pure so a regression test can feed both good and dead
 * jobs through the same function the packaged e2e uses.
 */
function topicsJobStarted(activity, library, { fileName, materialId }) {
	const work = (activity?.studyWork ?? []).find((entry) => String(entry?.title ?? "").includes(fileName));
	const steps = (work?.log ?? []).map((step) => String(step));
	const activityLine = String(work?.activity ?? "");
	// "New file in the subject: 1 page" is announced at start(); it is not work.
	const realStep = [...steps, activityLine].some((step) =>
		/extract|text|topic|idea|understood|skimm|outline/i.test(step) && !/^New file in /.test(step),
	);
	const stored = (library?.library?.materials ?? []).find((item) => item?.id === materialId);
	const digest = String(stored?.digest?.status ?? stored?.digestStatus ?? "");
	// Keyless (the e2e has no model): text extraction runs, then the topic stage fails fast with the
	// no-model error and the finished work leaves the activity feed before any poll can see it. That error
	// is only reachable AFTER extraction, so it proves the job ran to the model stage.
	const reachedModelStage = digest === "failed" && /no configured model/i.test(String(stored?.digest?.error ?? ""));
	return {
		ok: Boolean(realStep) || digest === "done" || reachedModelStage,
		live: Boolean(realStep),
		work: work ? { title: work.title, activity: work.activity, log: steps } : null,
		digest,
	};
}

module.exports = { topicsJobStarted };
