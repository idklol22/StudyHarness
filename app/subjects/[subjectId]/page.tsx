import { SubjectPage } from "@/components/study/subject-page";

export const dynamic = "force-dynamic";

export default async function SubjectRoute({ params }: { params: Promise<{ subjectId: string }> }) {
	const { subjectId } = await params;
	return <SubjectPage subjectId={subjectId} />;
}
