import { NOINDEX } from "@/lib/seo";
import GstSettingsClient from "./gst-settings-client";

export const metadata = { ...NOINDEX };

export default async function GstSettingsPage() {
  return <GstSettingsClient />;
}