import { PluginRouteScreen } from "@/components/static/screens";
import { pluginParams } from "@/src/static-routes";

export const dynamicParams = false;
export function generateStaticParams() {
	return pluginParams();
}

export default function PluginPage() {
	return <PluginRouteScreen />;
}
