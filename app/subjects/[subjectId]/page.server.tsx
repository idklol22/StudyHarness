import { SubjectRouteScreen } from "@/components/static/screens";

/** T182: the dev / normal-server variant. No `dynamicParams` and no
 * placeholder `generateStaticParams` — Next renders every real subject id on
 * demand. `npm run build:static` compiles `page.static.tsx` instead. */
export default function SubjectRoute() {
	return <SubjectRouteScreen />;
}
