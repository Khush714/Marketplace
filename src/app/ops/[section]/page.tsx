import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NOINDEX } from "@/lib/seo";
import OpsConsole from "../ops-console";
import { SECTION_IDS } from "../nav";

export const metadata: Metadata = {
  ...NOINDEX,
  robots: { ...NOINDEX.robots, nocache: true },
};

export default async function OpsSectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!SECTION_IDS.includes(section)) notFound();
  return <OpsConsole />;
}
