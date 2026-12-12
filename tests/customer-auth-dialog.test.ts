/**
 * The customer auth dialog supports phone and email OTP flows, with an optional
 * Google Sign-In button added above them. The mobile number is the only phone
 * identity field for sign-in; a name is collected only when creating an
 * account. These source checks keep the conditional from being widened back to
 * the sign-in path and keep Google from replacing the OTP UI.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(
  join(process.cwd(), "src/components/customer-auth-dialog.tsx"),
  "utf8"
);

const phoneStep = source.slice(
  source.indexOf('key="phone"'),
  source.indexOf("{error &&")
);
const codeStep = source.slice(
  source.indexOf('key="code"'),
  source.indexOf("{devCode &&")
);

const signupOnlyMarker = 'intent === "signup" && channel === "phone"';

test("sign-in phone step asks only for the mobile number", () => {
  assert.match(phoneStep, /Mobile number/);
  // Phone channel in sign-in only asks for mobile number
  const phoneChannelSignIn = phoneStep.slice(
    phoneStep.indexOf('channel === "phone"'),
    phoneStep.indexOf('channel === "email"')
  );
  assert.doesNotMatch(phoneChannelSignIn, /Your name/);
  assert.doesNotMatch(phoneChannelSignIn, /autoComplete="name"/);
});

test("sign-in OTP step does not render the name field", () => {
  // For sign-in, neither email nor phone channel has a name field in code step.
  // The name field only appears inside the `intent === "signup" && channel === "phone"` block.
  // Use the opening brace of that conditional block as the marker.
  const signupPhoneBlockStart = codeStep.indexOf('intent === "signup" && channel === "phone" && (');
  assert.notEqual(signupPhoneBlockStart, -1, "signup phone block marker must exist");
  
  const beforeSignupPhoneBlock = codeStep.slice(0, signupPhoneBlockStart);
  assert.match(beforeSignupPhoneBlock, /Verification code/);
  assert.doesNotMatch(beforeSignupPhoneBlock, /Your name/);
  assert.doesNotMatch(beforeSignupPhoneBlock, /\(optional\)/);
});

test("signup OTP step still collects a required name", () => {
  // Name field appears in both email channel (phone step) and phone channel (code step)
  const emailSignupPhone = phoneStep.slice(
    phoneStep.indexOf('channel === "email"'),
    phoneStep.indexOf("{error &&")
  );
  assert.match(emailSignupPhone, /Your name/);
  assert.match(emailSignupPhone, /required\b/);
  assert.match(emailSignupPhone, /autoComplete="name"/);

  // Phone channel code step also has name field for signup
  const phoneSignupCode = codeStep.slice(
    codeStep.indexOf(signupOnlyMarker),
    codeStep.indexOf("{devCode &&")
  );
  assert.match(phoneSignupCode, /Your name/);
  assert.match(phoneSignupCode, /required\b/);
  assert.match(phoneSignupCode, /autoComplete="name"/);
});

test("Google sign-in is added without removing the phone OTP fields", () => {
  assert.match(phoneStep, /Continue with Google/);
  assert.match(phoneStep, /Mobile number/);
  assert.match(codeStep, /Verification code/);

  const phoneSignupCode = codeStep.slice(
    codeStep.indexOf(signupOnlyMarker),
    codeStep.indexOf("{devCode &&")
  );
  assert.match(phoneSignupCode, /Your name/);
  assert.match(phoneSignupCode, /autoComplete="name"/);
});
