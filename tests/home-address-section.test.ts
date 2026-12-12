/**
 * The home address surface is the checkout address book, not the old locality
 * pill. These guards keep both views on the same selection and picker.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function source(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

test("the header shows the selected delivery address and opens its picker", () => {
  const header = source("src/components/site-header.tsx");
  assert.match(header, /useDeliveryAddress\(\)/);
  assert.match(header, /addressSummary\(selectedAddress!\)/);
  assert.match(header, /onClick=\{\(\) => openAddressPicker\(\)\}/);
  assert.doesNotMatch(header, /onClick=\{openPicker\}/);
  assert.match(header, /aria-label="Change delivery address"/);
});

test("the hero does not duplicate the header's address surface", () => {
  const hero = source("src/components/home-hero.tsx");
  assert.doesNotMatch(hero, /data-home-address=""/);
  assert.doesNotMatch(hero, /Delivering to/);
  assert.doesNotMatch(hero, /openAddressPicker\(/);
});

test("the address controller is mounted once above the app shell", () => {
  const providers = source("src/components/providers.tsx");
  assert.match(providers, /DeliveryAddressProvider/);
  assert.ok(
    providers.indexOf("<CustomerAccountProvider>") < providers.indexOf("<DeliveryAddressProvider>"),
    "the address controller needs the customer account context",
  );

  const context = source("src/lib/delivery-address-context.tsx");
  assert.match(context, /<AddressPicker/);
  assert.match(context, /deletableIds=\{deletableIds\}/);
  assert.match(context, /onPinChange=\{handlePinChange\}/);
  assert.match(context, /persistSelectedAddressId\(/);
});

test("selection commits announce themselves to surfaces outside checkout", () => {
  const helpers = source("src/lib/delivery-address.ts");
  assert.match(helpers, /export const SELECTED_ADDRESS_STORAGE_KEY/);
  assert.match(helpers, /export const DELIVERY_ADDRESS_CHANGED_EVENT/);
  assert.match(helpers, /window\.dispatchEvent\(new CustomEvent\(DELIVERY_ADDRESS_CHANGED_EVENT/);
});

test("checkout follows the shared selection and keeps account saves in sync", () => {
  const checkout = source("src/app/checkout/page.tsx");
  assert.match(checkout, /window\.addEventListener\(DELIVERY_ADDRESS_CHANGED_EVENT/);
  assert.match(checkout, /event\.key === SELECTED_ADDRESS_STORAGE_KEY/);
  assert.match(checkout, /const accountId = String\(data\.address\.id\)/);
  assert.match(checkout, /persistSelectedAddressId\(accountId\)/);

  const context = source("src/lib/delivery-address-context.tsx");
  assert.match(context, /const accountId = String\(created\.address\.id\)/);
  assert.match(context, /persistSelectedAddressId\(accountId\)/);
});
