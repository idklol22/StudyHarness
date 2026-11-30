import { SubjectRouteScreen } from "@/components/static/screens";
import { subjectParams } from "@/src/static-routes";

/** The HTML ships with the placeholder param; the client reads the real
 * subject id from usePathname(). CA rewrites /subjects/<id> to this file. */
export const dynamicParams = false;
export function generateStaticParams() {
	return subjectParams();
}

export default function SubjectRoute() {
	return <SubjectRouteScreen />;
}
