import { ChatRouteScreen } from "@/components/static/screens";
import { chatParams } from "@/src/static-routes";

export const dynamicParams = false;
export function generateStaticParams() {
	return chatParams();
}

export default function ChatPage() {
	return <ChatRouteScreen />;
}
