"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AddressPicker } from "@/components/address-picker";
import { useCustomerAccountOptional } from "@/lib/customer-account";
import {
  DELIVERY_ADDRESS_CHANGED_EVENT,
  SELECTED_ADDRESS_STORAGE_KEY,
  loadSelectedAddressId,
  normalizeAddress,
  persistSelectedAddressId,
  resolveAddressSelection,
  type Address,
  type MapPoint,
} from "@/lib/delivery-address";
import { localityNear } from "@/lib/domain";
import { useLocation } from "@/lib/location";
import { useProfileIdentity, useProfileReady } from "@/lib/profile";

export type DeliveryAddressPickerMode = "list" | "location";

interface DeliveryAddressValue {
  addresses: Address[];
  selectedId: string | null;
  selectedAddress: Address | null;
  ready: boolean;
  signedIn: boolean;
  openAddressPicker: (mode?: DeliveryAddressPickerMode) => void;
}

interface DeliveryAddressContextValue extends DeliveryAddressValue {
  closeAddressPicker: () => void;
  chooseAddress: (id: string) => void;
  saveAddress: (address: Address, saveToAccount: boolean) => void;
  deleteAddress: (id: string) => void;
  handlePinChange: (point: MapPoint) => void;
  deletableIds: Set<string>;
}

const DeliveryAddressContext = createContext<DeliveryAddressContextValue | null>(null);

interface AccountAddressPayload {
  id: string | number;
  label?: string;
  text?: string;
}

interface CreatedAccountAddressPayload {
  ok?: boolean;
  address?: { id?: string | number };
}

/**
 * Checkout used to own the saved-address controller. The home address surface
 * needs the same selection and the same picker, so the controller now lives in
 * the provider tree while checkout keeps its own route-local state. The shared
 * storage key and change event keep the two views consistent.
 */
export function DeliveryAddressProvider({ children }: { children: ReactNode }) {
  const identity = useProfileIdentity();
  const profileReady = useProfileReady();
  const accountAuth = useCustomerAccountOptional();
  const { setLocality } = useLocation();

  const status = accountAuth?.status ?? "signedOut";
  const signedIn = status === "signedIn";

  const [accountAddresses, setAccountAddresses] = useState<Address[]>([]);
  const [accountAddressesLoaded, setAccountAddressesLoaded] = useState(false);
  const [storedId, setStoredId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<DeliveryAddressPickerMode>("list");

  const allAddresses = useMemo(() => {
    if (!accountAddresses.length) return identity.addresses;
    const seen = new Set(accountAddresses.map((a) => `${a.label}::${a.text}`.toLowerCase()));
    const local = identity.addresses.filter(
      (a) => !seen.has(`${a.label}::${a.text}`.toLowerCase()),
    );
    return [...accountAddresses, ...local];
  }, [accountAddresses, identity.addresses]);

  // A signed-in snapshot must not bootstrap from the local default before the
  // account list arrives; the id resolver would otherwise pin the wrong row.
  const ready = profileReady && status !== "loading" && (!signedIn || accountAddressesLoaded);
  const selectedId = ready
    ? resolveAddressSelection(storedId ?? loadSelectedAddressId(), allAddresses)
    : null;

  const refreshAccountAddresses = useCallback(async () => {
    await Promise.resolve();
    if (!accountAuth || status !== "signedIn") {
      setAccountAddresses([]);
      setAccountAddressesLoaded(false);
      return;
    }
    setAccountAddressesLoaded(false);
    try {
      const res = await accountAuth.accountFetch("/api/customer/addresses", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; addresses?: AccountAddressPayload[] }
        | null;
      if (res.ok && data?.ok && Array.isArray(data.addresses)) {
        setAccountAddresses(
          data.addresses.map((a) =>
            normalizeAddress({
              id: String(a.id),
              label: a.label || "Other",
              text: a.text || "",
            }),
          ),
        );
      } else {
        setAccountAddresses([]);
      }
    } catch {
      setAccountAddresses([]);
    } finally {
      setAccountAddressesLoaded(true);
    }
  }, [accountAuth, status]);

  useEffect(() => {
    // Account addresses are session data, so the first read has to start in an
    // effect; the callback defers its writes behind an await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshAccountAddresses();
  }, [refreshAccountAddresses]);

  useEffect(() => {
    const onAddressChanged = (event: Event) => {
      const detail = (event as CustomEvent<string | null>).detail;
      setStoredId(detail === null || typeof detail === "string" ? detail : loadSelectedAddressId());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === SELECTED_ADDRESS_STORAGE_KEY) setStoredId(loadSelectedAddressId());
    };
    window.addEventListener(DELIVERY_ADDRESS_CHANGED_EVENT, onAddressChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(DELIVERY_ADDRESS_CHANGED_EVENT, onAddressChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const applyAddressLocality = useCallback(
    (address: Address | null) => {
      if (
        !address ||
        typeof address.latitude !== "number" ||
        typeof address.longitude !== "number"
      ) {
        return;
      }
      const match = localityNear(address.latitude, address.longitude);
      if (match.served) setLocality(match.locality.key);
    },
    [setLocality],
  );

  const chooseAddress = useCallback(
    (id: string) => {
      const next = allAddresses.find((a) => a.id === id);
      if (!next) return;
      setStoredId(id);
      persistSelectedAddressId(id);
      applyAddressLocality(next);
    },
    [allAddresses, applyAddressLocality],
  );

  const saveAddress = useCallback(
    (raw: Address, saveToAccount: boolean) => {
      const saved = identity.saveDeliveryAddress(raw);
      setStoredId(saved.id);
      persistSelectedAddressId(saved.id);
      applyAddressLocality(saved);
      if (saveToAccount && signedIn && accountAuth && saved.text.trim()) {
        void (async () => {
          try {
            const res = await accountAuth.accountFetch("/api/customer/addresses", {
              method: "POST",
              mutating: true,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ label: saved.label || "Other", text: saved.text }),
            });
            const created = (await res.json().catch(() => null)) as CreatedAccountAddressPayload | null;
            if (res.ok && created?.ok && created.address?.id !== undefined) {
              // The account copy replaces the local row once the list refreshes;
              // carry the shared selection over to its stable id.
              const accountId = String(created.address.id);
              setStoredId(accountId);
              persistSelectedAddressId(accountId);
            }
            if (res.ok) await refreshAccountAddresses();
          } catch {
            /* The local address is already saved; the account copy is best-effort. */
          }
        })();
      }
    },
    [accountAuth, applyAddressLocality, identity, refreshAccountAddresses, signedIn],
  );

  const deleteAddress = useCallback(
    (id: string) => {
      identity.removeAddress(id);
      if (selectedId !== id) return;
      const remaining = allAddresses.find(
        (a) => a.id !== id && identity.addresses.some((p) => p.id === a.id),
      );
      setStoredId(remaining?.id ?? null);
      persistSelectedAddressId(remaining?.id ?? null);
      applyAddressLocality(remaining ?? null);
    },
    [allAddresses, applyAddressLocality, identity, selectedId],
  );

  const handlePinChange = useCallback(
    (point: MapPoint) => {
      const match = localityNear(point.latitude, point.longitude);
      if (match.served) setLocality(match.locality.key);
    },
    [setLocality],
  );

  const openAddressPicker = useCallback((mode: DeliveryAddressPickerMode = "list") => {
    setPickerMode(mode);
    setPickerOpen(true);
  }, []);

  const closeAddressPicker = useCallback(() => setPickerOpen(false), []);

  const selectedAddress = useMemo(
    () => allAddresses.find((a) => a.id === selectedId) ?? null,
    [allAddresses, selectedId],
  );

  const deletableIds = useMemo(
    () => new Set(identity.addresses.map((a) => a.id)),
    [identity.addresses],
  );

  // Picker state stays out of the public value so opening the sheet does not
  // re-render the header and hero just to flip a boolean.
  const value = useMemo<DeliveryAddressContextValue>(
    () => ({
      addresses: allAddresses,
      selectedId,
      selectedAddress,
      ready,
      signedIn,
      openAddressPicker,
      closeAddressPicker,
      chooseAddress,
      saveAddress,
      deleteAddress,
      handlePinChange,
      deletableIds,
    }),
    [
      allAddresses,
      selectedId,
      selectedAddress,
      ready,
      signedIn,
      openAddressPicker,
      closeAddressPicker,
      chooseAddress,
      saveAddress,
      deleteAddress,
      handlePinChange,
      deletableIds,
    ],
  );

  return (
    <DeliveryAddressContext.Provider value={value}>
      {children}
      {pickerOpen && (
        <AddressPicker
          key={pickerMode}
          addresses={allAddresses}
          selectedId={selectedId}
          signedIn={signedIn}
          initialView={pickerMode}
          deletableIds={deletableIds}
          onClose={closeAddressPicker}
          onSelect={(id) => {
            chooseAddress(id);
            closeAddressPicker();
          }}
          onSave={(address, saveToAccount) => {
            saveAddress(address, saveToAccount);
            closeAddressPicker();
          }}
          onDelete={deleteAddress}
          onPinChange={handlePinChange}
        />
      )}
    </DeliveryAddressContext.Provider>
  );
}

export function useDeliveryAddress(): DeliveryAddressContextValue {
  const ctx = useContext(DeliveryAddressContext);
  if (!ctx) throw new Error("useDeliveryAddress must be used within DeliveryAddressProvider");
  return ctx;
}
