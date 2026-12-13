import { NOINDEX } from "@/lib/seo";
import { RequirePartnerSession } from "@/lib/partner-session";
import GstSettingsClient from "./gst-settings-client";

export const metadata = { ...NOINDEX };

export default async function GstSettingsPage() {
  return (
    <RequirePartnerSession
      title="Sign in to manage GST"
      subtitle="GST settings are scoped to your restaurant session."
    >
      <GstSettingsClient />
    </RequirePartnerSession>
  );
}