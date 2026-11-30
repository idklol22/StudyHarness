import { Suspense } from "react";
import { ReadRouteScreen } from "@/components/static/screens";
import { materialParams } from "@/src/static-routes";

/** `read` is a static segment that wins over the sibling [topicId] route. */
export const dynamicParams = false;
export function generateStaticParams() {
	return materialParams();
}

export default function ReadRoute() {
	return <Suspense fallback={null}><ReadRouteScreen /></Suspense>;
}
