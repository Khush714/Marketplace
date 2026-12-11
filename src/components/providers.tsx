"use client";

import type { ReactNode } from "react";
import { CartProvider } from "@/lib/cart";
import { CustomerNotificationsProvider } from "@/components/customer-notifications";
import { ConsentProvider } from "@/lib/consent";
import { CustomerAccountProvider } from "@/lib/customer-account";
import { LocationProvider, useLocationPicker } from "@/lib/location";
import { ProfileProvider } from "@/lib/profile";
import { ToastProvider } from "@/lib/toast";
import { ConsentSurface } from "@/components/consent-banner";
import { LocationPicker } from "@/components/location-picker";
import { SearchProvider } from "@/components/search-overlay";
import { ReferralProvider } from "@/components/referral-ui";
import { DeliveryAddressProvider } from "@/lib/delivery-address-context";

function LocationPickerHost() {
  const { isPickerOpen } = useLocationPicker();
  return isPickerOpen ? <LocationPicker /> : null;
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <LocationProvider>
      {/* Above ProfileProvider, which reads the consent record to decide whether
          it may record favourites and recent searches. ConsentSurface has to sit
          below both — it needs the record to render and the profile to clear. */}
      <ConsentProvider>
        <ProfileProvider>
          <CustomerAccountProvider>
            <DeliveryAddressProvider>
              <ReferralProvider>
              <CartProvider>
              <ToastProvider>
                <CustomerNotificationsProvider>
                  <SearchProvider>
                    {children}
                    <LocationPickerHost />
                    <ConsentSurface />
                  </SearchProvider>
                </CustomerNotificationsProvider>
              </ToastProvider>
            </CartProvider>
            </ReferralProvider>
            </DeliveryAddressProvider>
          </CustomerAccountProvider>
        </ProfileProvider>
      </ConsentProvider>
    </LocationProvider>
  );
}
