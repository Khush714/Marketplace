import type { Metadata } from "next";
import type { ReactNode } from "react";
import { opsTokenOptional } from "@/lib/ops-auth";
import { NOINDEX } from "@/lib/seo";
import OpsApp from "./ops-app";

/**
 * The privileged half of the platform: this console mints partner codes and
 * drives the delivery and payment workers by hand. NOINDEX with nocache keeps
 * it out of crawlers and prevents an operator reloading mid-incident from being
 * served a cached console.
 */
export const metadata: Metadata = {
  title: "Ops console",
  description: "Internal operations console.",
  robots: { ...NOINDEX.robots, nocache: true },
};

/**
 * `open` is resolved on the server and handed to the client app as a boolean —
 * never the token itself. The owner-key state lives in this layout so client
 * navigation between /ops/* workspaces keeps the verified restaurant scope.
 */
export default function OpsLayout({ children }: { children: ReactNode }) {
  return <OpsApp open={opsTokenOptional()}>{children}</OpsApp>;
}

export const dynamic = "force-dynamic";
