"use client";

import { useCallback, useState } from "react";
import { Banknote, RefreshCw, Scale, ShieldAlert, User, Users } from "lucide-react";
import { type OpsCall } from "./ops-console";
import { Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, TableScroll, TableWrap, thClass, tdClass } from "./ui";

const CONTACT_TYPES = ["vendor", "customer", "employee", "self"];

export function RazorpayXBeneficiaryPanel({
  canAct,
  call,
  restaurantId,
}: {
  canAct: boolean;
  call: OpsCall;
  restaurantId: string;
}) {
  type ContactListItem = { id: number; payoutAccountId: number; contactReferenceId: string | null; contactId: string | null; status: string; createdAt: string; updatedAt: string; madeCurrentAt: string | null; supersededAt: string | null; };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reconciliationRecords, setReconciliationRecords] = useState<{
    reservations: FundAccountReservation[];
    contactReservations: ContactReservation[];
    evidence: ReconciliationEvidence[];
  } | null>(null);

  const [contactRowIdInput, setContactRowIdInput] = useState("");
  const [contacts, setContacts] = useState<ContactListItem[]>([]);
  const [contactsBusy, setContactsBusy] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [localRequestId] = useState(() => `fra_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  const [creationBusy, setCreationBusy] = useState(false);
  const [creationError, setCreationError] = useState<string | null>(null);
  const [creationSuccess, setCreationSuccess] = useState(false);

  const [contactPayoutAccountIdInput, setContactPayoutAccountIdInput] = useState("");
  const [contactNameInput, setContactNameInput] = useState("");
  const [contactTypeInput, setContactTypeInput] = useState("");
  const [contactEmailInput, setContactEmailInput] = useState("");
  const [contactNumberInput, setContactNumberInput] = useState("");
  const [contactReferenceInput, setContactReferenceInput] = useState("");
  const [contactCreationBusy, setContactCreationBusy] = useState(false);
  const [contactCreationError, setContactCreationError] = useState<string | null>(null);
  const [contactCreationSuccess, setContactCreationSuccess] = useState(false);

  const loadContacts = useCallback(async () => {
    if (!canAct || !restaurantId) return;
    setContactsBusy(true);
    setContactsError(null);
    try {
      const data = await call<{ ok: boolean; error?: string; contacts?: ContactListItem[] }>(
        `/api/ops/razorpayx/contacts?restaurantId=${encodeURIComponent(restaurantId)}`,
      );
      if (!data.ok) throw new Error(data.error ?? "Unable to load contacts.");
      const rows = Array.isArray(data.contacts) ? data.contacts : [];
      setContacts(rows);
      return rows;
    } catch (e) {
      setContactsError(e instanceof Error ? e.message : "Unable to load contacts.");
      setContacts([]);
    } finally {
      setContactsBusy(false);
    }
  }, [call, canAct, restaurantId]);
  const createContact = useCallback(async () => {
    if (!canAct || !restaurantId) return;

    const parsedPayoutAccountId = Number(contactPayoutAccountIdInput);
    if (!Number.isSafeInteger(parsedPayoutAccountId) || parsedPayoutAccountId <= 0) {
      setContactCreationError("Invalid payout account ID.");
      return;
    }
    if (!contactNameInput || contactNameInput.trim().length === 0) {
      setContactCreationError("Contact name is required.");
      return;
    }
    if (!CONTACT_TYPES.includes(contactTypeInput)) {
      setContactCreationError("Invalid contact type.");
      return;
    }

    setContactCreationBusy(true);
    setContactCreationError(null);
    setContactCreationSuccess(false);

    try {
      const data = await call<{ ok: boolean; error?: string; result?: unknown }>(
        "/api/ops/razorpayx/contacts",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            payoutAccountId: parsedPayoutAccountId,
            localRequestId,
            restaurantId: Number(restaurantId),
            contact: {
              name: contactNameInput.trim(),
              type: contactTypeInput,
              email: contactEmailInput.trim() || undefined,
              contact: contactNumberInput.trim() || undefined,
              referenceId: contactReferenceInput.trim() || undefined,
            },
          }),
        },
      );

      if (!data.ok) {
        setContactCreationError(data.error ?? "Contact creation failed.");
      } else {
        setContactCreationSuccess(true);
        const refreshed = await loadContacts();
        const newestCurrent = refreshed?.filter((contact) => contact.status === "current" && contact.contactId && contact.payoutAccountId === parsedPayoutAccountId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (newestCurrent) setContactRowIdInput(String(newestCurrent.id));
      }
    } catch (e) {
      setContactCreationError(e instanceof Error ? e.message : "Contact creation failed.");
    } finally {
      setContactCreationBusy(false);
    }
  }, [call, canAct, restaurantId, contactPayoutAccountIdInput, contactNameInput, contactTypeInput, contactEmailInput, contactNumberInput, contactReferenceInput, localRequestId, loadContacts]);

  const createFundAccount = useCallback(async () => {
    if (!canAct || !restaurantId) return;

    const parsedContactRowId = Number(contactRowIdInput);
    if (!Number.isSafeInteger(parsedContactRowId) || parsedContactRowId <= 0) {
      setCreationError("Invalid contact reservation ID.");
      return;
    }

    setCreationBusy(true);
    setCreationError(null);
    setCreationSuccess(false);

    try {
      const data = await call<{ ok: boolean; error?: string; result?: unknown }>(
        "/api/ops/razorpayx/fund-accounts",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contactRowId: parsedContactRowId,
            localRequestId,
            restaurantId: Number(restaurantId),
          }),
        },
      );

      if (!data.ok) {
        setCreationError(data.error ?? "Fund account creation failed.");
      } else {
        setCreationSuccess(true);
      }
    } catch (e) {
      setCreationError(e instanceof Error ? e.message : "Fund account creation failed.");
    } finally {
      setCreationBusy(false);
    }
  }, [call, canAct, restaurantId, contactRowIdInput, localRequestId]);

  type FundAccountReservation = {
    id: number;
    restaurantId: number;
    payoutAccountId: number;
    contactRowId: number;
    localRequestId: string;
    providerContactId: string;
    providerFundAccountId: string | null;
    destinationVersion: number;
    accountType: string;
    bankPayoutMode: string | null;
    errorCode: string | null;
    createdAt: string;
    updatedAt: string;
    reconciliationRequiredAt: string | null;
  };

  type ContactReservation = {
    id: number;
    restaurantId: number;
    payoutAccountId: number;
    localRequestId: string;
    providerContactId: string | null;
    providerContactReference: string | null;
    errorCode: string | null;
    createdAt: string;
    updatedAt: string;
    reconciliationRequiredAt: string | null;
  };

  type ReconciliationEvidence = {
    id: number;
    restaurantId: number;
    contactReservationId: number | null;
    fundAccountReservationId: number | null;
    eventType: string;
    recordedBy: string;
    evidenceNote: string;
    evidenceReference: string | null;
    createdAt: string;
  };

  const load = useCallback(async () => {
    if (!canAct) return;
    setBusy(true);
    setError(null);
    setReconciliationRecords(null);
    try {
      const data = await call<{
        ok: boolean;
        error?: string;
        reservations: FundAccountReservation[];
        contactReservations: ContactReservation[];
        evidence: ReconciliationEvidence[];
      }>("/api/ops/razorpayx/reconciliation/restaurant");
      if (!data.ok) {
        setError(data.error ?? "Unable to fetch reconciliation queue.");
        setReconciliationRecords(null);
      } else {
        setReconciliationRecords(data);
        setError(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load beneficiaries");
      setReconciliationRecords(null);
    } finally {
      setBusy(false);
    }
  }, [call, canAct]);

  return (
    <div>
      <PageHeader
        icon={Users}
        eyebrow="Finance"
        title="RazorpayX Beneficiaries"
        description="Manage merchant contacts, bank/UPI fund accounts and payout beneficiary assignments."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void load()}
            disabled={!canAct || busy}
          >
            <RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} /> Refresh
          </Button>
        }
      />

      {!restaurantId ? (
        <Card className="p-8 text-center">
          <ShieldAlert className="mx-auto size-8 text-brand-400" />
          <h2 className="mt-3 font-display text-base font-bold text-stone-100">Restaurant scope required</h2>
          <p className="mt-1 text-sm text-stone-500">Verify an owner key to inspect this restaurant&apos;s beneficiary records.</p>
        </Card>
      ) : null}

      {error ? (
        <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div>
      ) : null}

      {!restaurantId ? null : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="overflow-hidden p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-stone-50">Contacts</h2>
                <p className="mt-0.5 text-xs text-stone-500">Create a RazorpayX contact from an existing payout account.</p>
              </div>
              {contactCreationBusy ? (
                <Badge tone="neutral">Creating…</Badge>
              ) : contactCreationSuccess ? (
                <Badge tone="success">Created</Badge>
              ) : null}
            </div>
            {contactCreationBusy ? (
              <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <RefreshCw className="size-6 animate-spin text-stone-500" />
                <p className="mt-2 text-xs text-stone-500">Creating contact…</p>
              </div>
            ) : contactCreationSuccess ? (
              <EmptyState icon={User} title="Contact created" description="The contact has been created and bound to the payout account." />
            ) : (
              <>
                {contactCreationError ? (
                  <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{contactCreationError}</div>
                ) : null}
                <Field label="Payout account ID" hint="Enter the ID of an existing payout account.">
                  <Input
                    value={contactPayoutAccountIdInput}
                    onChange={(e) => setContactPayoutAccountIdInput(e.target.value.replace(/\D/g, "").slice(0, 10))}
                    placeholder="e.g. 42"
                    inputMode="numeric"
                    aria-label="Payout account ID"
                  />
                </Field>
                <Field label="Contact name" hint="Full name of the contact.">
                  <Input
                    value={contactNameInput}
                    onChange={(e) => setContactNameInput(e.target.value.trim().slice(0, 50))}
                    placeholder="e.g. John Doe"
                    aria-label="Contact name"
                  />
                </Field>
                <Field label="Contact type" hint="Type of contact.">
                  <Select
                    value={contactTypeInput}
                    onChange={(e) => setContactTypeInput(e.target.value)}
                    aria-label="Contact type"
                  >
                    <option value="vendor">Vendor</option>
                    <option value="customer">Customer</option>
                    <option value="employee">Employee</option>
                    <option value="self">Self</option>
                  </Select>
                </Field>
                <Field label="Email" hint="Contact email address (optional).">
                  <Input
                    value={contactEmailInput}
                    onChange={(e) => setContactEmailInput(e.target.value.trim().slice(0, 255))}
                    placeholder="e.g. contact@example.com"
                    aria-label="Contact email"
                  />
                </Field>
                <Field label="Phone" hint="Contact phone number (optional).">
                  <Input
                    value={contactNumberInput}
                    onChange={(e) => setContactNumberInput(e.target.value.trim().slice(0, 20))}
                    placeholder="e.g. +1234567890"
                    aria-label="Contact phone"
                  />
                </Field>
                <Field label="Reference ID" hint="Optional reference ID (optional).">
                  <Input
                    value={contactReferenceInput}
                    onChange={(e) => setContactReferenceInput(e.target.value.trim().slice(0, 40))}
                    placeholder="e.g. ref-123"
                    aria-label="Contact reference ID"
                  />
                </Field>
                <div className="mt-4 text-xs text-stone-500">
                  Local request ID:{" "}
                  <span className="font-mono truncate">{localRequestId}</span>
                </div>
                <Button
                  variant="primary"
                  className="disabled:!opacity-75 disabled:!saturate-50 disabled:!shadow-none"
                  onClick={() => void createContact()}
                  disabled={
                    !canAct ||
                    contactCreationBusy ||
                    !Number.isSafeInteger(Number(contactPayoutAccountIdInput)) ||
                    Number(contactPayoutAccountIdInput) <= 0 ||
                    !contactNameInput.trim() ||
                    !CONTACT_TYPES.includes(contactTypeInput)
                  }
                >
                  Create Contact
                </Button>
              </>
            )}
          </Card>

          <Card className="overflow-hidden p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-stone-50">Fund Accounts</h2>
                <p className="mt-0.5 text-xs text-stone-500">Create a fund account from an existing contact reservation.</p>
              </div>
              {creationBusy ? (
                <Badge tone="neutral">Creating…</Badge>
              ) : creationSuccess ? (
                <Badge tone="success">Created</Badge>
              ) : null}
            </div>
            {creationBusy ? (
              <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <RefreshCw className="size-6 animate-spin text-stone-500" />
                <p className="mt-2 text-xs text-stone-500">Creating fund account…</p>
              </div>
            ) : creationSuccess ? (
              <EmptyState icon={Banknote} title="Fund account created" description="The fund account has been created and bound to the contact." />
            ) : (
              <>
                {creationError ? (
                  <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{creationError}</div>
                ) : null}
                <div className="mb-3 flex items-center justify-between gap-3">
                  <p className="text-xs text-stone-500">Select an existing current contact.</p>
                  <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => void loadContacts()} disabled={!canAct || contactsBusy}>
                    {contactsBusy ? "Refreshing..." : "Refresh contacts"}
                  </Button>
                </div>
                {contactsError ? <div className="mb-3 text-xs text-rose-300">{contactsError}</div> : null}
                {contactsBusy && contacts.length === 0 ? <p className="mb-3 text-xs text-stone-500">Loading contacts...</p> : null}
                <Field label="Current contact" hint="Only current contacts with a provider contact ID can be selected.">
                  <Select value={contactRowIdInput} onChange={(e) => setContactRowIdInput(e.target.value)} aria-label="Current contact">
                    <option value="">Select a contact</option>
                    {contacts.filter((contact) => contact.status === "current" && Boolean(contact.contactId)).map((contact) => (
                      <option key={contact.id} value={String(contact.id)}>
                        {`#${contact.id} · ${contact.contactReferenceId || contact.contactId} · Payout account ${contact.payoutAccountId}`}
                      </option>
                    ))}
                  </Select>
                </Field>
                {!contactsBusy && !contactsError && contacts.filter((contact) => contact.status === "current" && Boolean(contact.contactId)).length === 0 ? (
                  <p className="mt-2 text-xs text-stone-500">No current contacts available. Create a contact first, then refresh.</p>
                ) : null}
                <div className="mt-4 text-xs text-stone-500">
                  Local request ID:{" "}
                  <span className="font-mono truncate">{localRequestId}</span>
                </div>
                <Button
                  variant="primary"
                  className="disabled:!opacity-75 disabled:!saturate-50 disabled:!shadow-none"
                  onClick={() => void createFundAccount()}
                  disabled={
                    !canAct ||
                    creationBusy ||
                    !Number.isSafeInteger(Number(contactRowIdInput)) ||
                    Number(contactRowIdInput) <= 0
                  }
                >
                  Create Fund Account
                </Button>
              </>
            )}
          </Card>

          <Card className="overflow-hidden p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-stone-50">Beneficiary Selection</h2>
                <p className="mt-0.5 text-xs text-stone-500">Assign default fund accounts to contacts for payout routing.</p>
              </div>
              <Badge tone="neutral">No records available</Badge>
            </div>
            <EmptyState icon={ShieldAlert} title="No beneficiary assignments" description="Payout beneficiary assignments appear here once configured." />
          </Card>

          <Card className="overflow-hidden p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-stone-50">Reconciliation</h2>
                <p className="mt-0.5 text-xs text-stone-500">Match beneficiary payouts against settled funds.</p>
              </div>
              {busy ? (
                <Badge tone="neutral">Loading…</Badge>
              ) : reconciliationRecords === null && error === null ? (
                <Badge tone="neutral">Not loaded</Badge>
              ) : reconciliationRecords === null ? (
                <Badge tone="neutral">Unavailable</Badge>
              ) : (
                <Badge tone="neutral">
                  {reconciliationRecords.reservations.length + reconciliationRecords.contactReservations.length + reconciliationRecords.evidence.length} records
                </Badge>
              )}
            </div>
            {busy ? (
              <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <RefreshCw className="size-6 animate-spin text-stone-500" />
                <p className="mt-2 text-xs text-stone-500">Loading reconciliation records…</p>
              </div>
            ) : reconciliationRecords === null && error === null ? (
              <EmptyState
                icon={Scale}
                title="Not loaded yet"
                description="Select Refresh to load reconciliation records."
              />
            ) : reconciliationRecords === null ? (
              <EmptyState
                icon={ShieldAlert}
                title="Unable to load reconciliation records"
                description={error ?? "Could not load reconciliation records."}
              />
            ) : (
              <div className="space-y-6">
                <section>
                  <h3 className="font-semibold text-sm text-stone-400 uppercase tracking-wider mb-3">Fund-account reservations</h3>
                  {reconciliationRecords.reservations.length === 0 ? (
                    <EmptyState icon={Banknote} title="No fund-account reservations" description="Fund-account reservations requiring reconciliation appear here." />
                  ) : (
                    <TableWrap className="rounded-xl border border-white/[0.07]">
                      <TableScroll>
                        <table className="w-full min-w-[760px]">
                          <thead>
                            <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                              <th className={thClass}>Local request</th>
                              <th className={thClass}>Account type</th>
                              <th className={thClass}>Payout mode</th>
                              <th className={thClass}>Provider contact</th>
                              <th className={thClass}>Provider fund account</th>
                              <th className={thClass}>Error</th>
                              <th className={thClass}>Required at</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/[0.05]">
                            {reconciliationRecords.reservations.map((r) => (
                              <tr key={r.id} className="transition-colors hover:bg-white/[0.03]">
                                <td className={tdClass}>{r.localRequestId}</td>
                                <td className={tdClass}>{r.accountType}</td>
                                <td className={tdClass}>{r.bankPayoutMode ?? "—"}</td>
                                <td className={tdClass}>{r.providerContactId}</td>
                                <td className={tdClass}>{r.providerFundAccountId ?? "—"}</td>
                                <td className={tdClass}>{r.errorCode ?? "—"}</td>
                                <td className={tdClass}>{r.reconciliationRequiredAt ?? "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </TableScroll>
                    </TableWrap>
                  )}
                </section>
                <section>
                  <h3 className="font-semibold text-sm text-stone-400 uppercase tracking-wider mb-3">Contact reservations</h3>
                  {reconciliationRecords.contactReservations.length === 0 ? (
                    <EmptyState icon={User} title="No contact reservations" description="Contact reservations requiring reconciliation appear here." />
                  ) : (
                    <TableWrap className="rounded-xl border border-white/[0.07]">
                      <TableScroll>
                        <table className="w-full min-w-[760px]">
                          <thead>
                            <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                              <th className={thClass}>Local request</th>
                              <th className={thClass}>Provider contact</th>
                              <th className={thClass}>Provider contact reference</th>
                              <th className={thClass}>Error</th>
                              <th className={thClass}>Required at</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/[0.05]">
                            {reconciliationRecords.contactReservations.map((r) => (
                              <tr key={r.id} className="transition-colors hover:bg-white/[0.03]">
                                <td className={tdClass}>{r.localRequestId}</td>
                                <td className={tdClass}>{r.providerContactId ?? "—"}</td>
                                <td className={tdClass}>{r.providerContactReference ?? "—"}</td>
                                <td className={tdClass}>{r.errorCode ?? "—"}</td>
                                <td className={tdClass}>{r.reconciliationRequiredAt ?? "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </TableScroll>
                    </TableWrap>
                  )}
                </section>
                <section>
                  <h3 className="font-semibold text-sm text-stone-400 uppercase tracking-wider mb-3">Evidence history</h3>
                  {reconciliationRecords.evidence.length === 0 ? (
                    <EmptyState icon={Scale} title="No reconciliation evidence" description="Reconciliation evidence records appear here once recorded." />
                  ) : (
                    <TableWrap className="rounded-xl border border-white/[0.07]">
                      <TableScroll>
                        <table className="w-full min-w-[760px]">
                          <thead>
                            <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                              <th className={thClass}>Event type</th>
                              <th className={thClass}>Recorded by</th>
                              <th className={thClass}>Evidence note</th>
                              <th className={thClass}>Evidence reference</th>
                              <th className={thClass}>Created at</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/[0.05]">
                            {reconciliationRecords.evidence.map((e) => (
                              <tr key={e.id} className="transition-colors hover:bg-white/[0.03]">
                                <td className={tdClass}>{e.eventType}</td>
                                <td className={tdClass}>{e.recordedBy}</td>
                                <td className={tdClass}>{e.evidenceNote}</td>
                                <td className={tdClass}>{e.evidenceReference ?? "—"}</td>
                                <td className={tdClass}>{e.createdAt}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </TableScroll>
                    </TableWrap>
                  )}
                </section>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
