import { ReadRouteScreen } from "@/components/static/screens";

/** T182: the dev / normal-server variant — every real material id renders.
 * `read` is a static segment that wins over the sibling [topicId] route. */
export default function ReadRoute() {
	return <ReadRouteScreen />;
}
