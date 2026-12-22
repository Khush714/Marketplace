"use client";

import { Button, Field, Input, Modal } from "./ui";
import { ShieldCheck } from "lucide-react";

export default function OwnerKeyModal({
  open,
  restaurantId,
  ownerKey,
  verified,
  openSurface,
  verifyBusy,
  onSaveRestaurant,
  onSaveKey,
  onVerify,
  onClearKey,
  onClose,
}: {
  open: boolean;
  restaurantId: string;
  ownerKey: string;
  verified: boolean;
  openSurface: boolean;
  verifyBusy: boolean;
  onSaveRestaurant: (value: string) => void;
  onSaveKey: (value: string) => void;
  onVerify: () => Promise<boolean>;
  onClearKey: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Owner key & scope"
      subtitle="Verify an owner key to scope every privileged action to a single restaurant."
      footer={
        <>
          {verified || restaurantId ? (
            <Button variant="danger" onClick={() => { onClearKey(); onClose(); }}>
              Clear key
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={verifyBusy} onClick={() => void onVerify()}>Verify key</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Restaurant ID">
          <Input
            value={restaurantId}
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => onSaveRestaurant(e.target.value.replace(/\D/g, "").trim())}
            placeholder="e.g. 12"
            className="font-mono"
          />
        </Field>
        <Field label="Owner key">
          <Input
            type="password"
            value={ownerKey}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => onSaveKey(e.target.value.trim())}
            placeholder="Single-use recovery credential"
            className="font-mono"
          />
        </Field>
        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.07] px-3.5 py-3 text-xs leading-relaxed text-emerald-300">
          <ShieldCheck className="mt-px size-4 shrink-0" />
          <span>
            {verified
              ? `Verified — console scoped to restaurant ${restaurantId}.`
              : openSurface
                ? "Development open surface: calls are accepted, but no restaurant scope is selected."
                : "Without a verified key, privileged routes return 401."}
          </span>
        </div>
      </div>
    </Modal>
  );
}
