import { guardRead } from "@/lib/abuse";
import {
  isCustomerAuthAvailable,
  isCustomerEmailAuthAvailable,
} from "@/lib/customer-auth-otp";
import { isGoogleAuthConfigured } from "@/lib/customer-google-auth";

export const dynamic = "force-dynamic";

/**
 * Which sign-in channels this deployment can actually complete. Booleans only —
 * no secrets, no account state, no OTP details. Lets the dialog skip a channel
 * that would immediately fail closed (e.g. phone without an SMS provider).
 */
export function GET(req: Request) {
  const blocked = guardRead(req, "customerAuthStart");
  if (blocked) return blocked;

  return Response.json(
    {
      ok: true,
      phone: isCustomerAuthAvailable(),
      email: isCustomerEmailAuthAvailable(),
      google: isGoogleAuthConfigured(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
