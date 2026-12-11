import type { Metadata } from "next";
import type { ReactNode } from "react";
import { NOINDEX } from "@/lib/seo";

/**
 * The sign-up route is per-visitor: it opens on a referral link and holds the
 * sign-up form for that browser. Layout-carried metadata because the page is a
 * client component and cannot export `metadata` itself.
 */
export const metadata: Metadata = {
  title: "Create your account",
  description: "Create a crave. account after following a friend's invite.",
  ...NOINDEX,
};

export default function SignupLayout({ children }: { children: ReactNode }) {
  return children;
}
