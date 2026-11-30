import { TopicRouteScreen } from "@/components/static/screens";
import { topicParams } from "@/src/static-routes";

export const dynamicParams = false;
export function generateStaticParams() {
	return topicParams();
}

export default function TopicRoute() {
	return <TopicRouteScreen />;
}
