/** Customer-safe, downloadable payment receipt. No GST taxonomy is asserted. */

import type { OrderItemSnapshot } from "@/db/schema";
import { orderItemLineTotalCents } from "@/db/schema";

export interface InvoiceOrder {
  code: string;
  createdAt: string;
  restaurantName: string;
  customerName: string;
  addressText: string;
  paymentStatus: string;
  paymentMethod: string;
  items: OrderItemSnapshot[];
  subtotalCents: number;
  discountCents: number;
  deliveryFeeCents: number;
  platformFeeCents: number;
  tipCents: number;
  totalCents: number;
}

export function rupees(cents: number): string {
  return `₹${(cents / 100).toFixed(2)}`;
}

function esc(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function invoiceDocument(order: InvoiceOrder) {
  const lines = order.items.map((item) => ({
    name: item.name,
    quantity: item.quantity,
    priceCents: item.priceCents,
    modifiers: item.modifiers ?? [],
    amountCents: orderItemLineTotalCents(item),
    isVeg: item.isVeg,
  }));
  return {
    documentNumber: `RCP-${order.code}`,
    issuedAt: order.createdAt,
    restaurantName: order.restaurantName,
    customerName: order.customerName,
    addressText: order.addressText,
    paymentMethod: order.paymentMethod,
    lines,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    deliveryFeeCents: order.deliveryFeeCents,
    platformFeeCents: order.platformFeeCents,
    tipCents: order.tipCents,
    totalCents: order.totalCents,
    paymentStatus: order.paymentStatus,
  };
}

export function invoiceHtml(order: InvoiceOrder): string {
  const doc = invoiceDocument(order);
  const issuedDate = formatDate(doc.issuedAt);
  const issuedTime = new Date(doc.issuedAt).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });

  // Build item rows with modifiers
  const rows = doc.lines
    .map((line) => {
      const modifierRows = line.modifiers
        .map(
          (mod) =>
            `<tr class="modifier-row"><td colspan="4" class="modifier-cell">+ ${esc(mod.name)} × ${mod.quantity} <span class="num">${rupees(mod.priceCents * mod.quantity)}</span></td></tr>`,
        )
        .join("");

      const vegBadge = line.isVeg
        ? '<span class="veg-badge" aria-label="Vegetarian">✓ Veg</span>'
        : "";

      return `
        <tr class="item-row">
          <td class="item-cell">
            <div class="item-name">${esc(line.name)} ${vegBadge}</div>
            ${modifierRows}
          </td>
          <td class="num qty">${line.quantity}</td>
          <td class="num unit-price">${rupees(line.priceCents)}</td>
          <td class="num line-total">${rupees(line.amountCents)}</td>
        </tr>`;
    })
    .join("");

  const showDiscount = doc.discountCents > 0;
  const showTip = doc.tipCents > 0;
  const showPlatformFee = doc.platformFeeCents > 0;
  const showDeliveryFee = doc.deliveryFeeCents > 0;

  const paymentStatusClass = doc.paymentStatus.toUpperCase() === "PAID" ? "status-paid" : "status-pending";
  const paymentStatusLabel = doc.paymentStatus.toUpperCase() === "PAID" ? "Paid" : "Pending";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(doc.documentNumber)}</title>
<style>
  * { box-sizing: border-box; }
  @page { size: auto; margin: 10mm 12mm; }
  @media print {
    html, body { height: auto; }
    .no-print { display: none !important; }
    .page-break { page-break-before: always; }
    table { page-break-inside: auto; }
    tr { page-break-inside: avoid; page-break-after: auto; }
    thead { display: table-header-group; }
    tfoot { display: table-footer-group; }
  }
  body {
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 12px;
    line-height: 1.5;
    color: #1a1a2e;
    background: #fff;
    margin: 0;
    padding: 0;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  .receipt {
    max-width: 210mm;
    margin: 0 auto;
    padding: 24px 28px 32px;
  }
  /* Header */
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #1a1a2e;
    padding-bottom: 16px;
    margin-bottom: 20px;
  }
  .brand {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .brand-name {
    font-family: "Bricolage Grotesque", "Inter", sans-serif;
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.5px;
    color: #1a1a2e;
  }
  .brand-tagline {
    font-size: 11px;
    color: #6b6b80;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.8px;
  }
  .doc-info {
    text-align: right;
    min-width: 180px;
  }
  .doc-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 1.2px;
    color: #6b6b80;
    margin-bottom: 6px;
  }
  .doc-number {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 16px;
    font-weight: 600;
    color: #1a1a2e;
    margin-bottom: 4px;
  }
  .doc-date {
    font-size: 12px;
    color: #4a4a5e;
  }
  .doc-time {
    font-size: 11px;
    color: #6b6b80;
  }
  /* Sections */
  .section {
    margin-bottom: 20px;
  }
  .section-title {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 1px;
    color: #6b6b80;
    margin-bottom: 8px;
    padding-bottom: 4px;
    border-bottom: 1px solid #e8e8f0;
  }
  .section-body {
    font-size: 12px;
    color: #1a1a2e;
    line-height: 1.6;
  }
  .section-body p { margin: 0 0 4px; }
  .section-body .label {
    font-weight: 600;
    color: #4a4a5e;
    display: inline-block;
    min-width: 80px;
  }
  /* Items Table */
  .items-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 16px;
    font-size: 12px;
  }
  .items-table thead {
    background: #f5f5f8;
    border-bottom: 2px solid #1a1a2e;
  }
  .items-table th {
    text-align: left;
    padding: 10px 8px;
    font-weight: 600;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: #4a4a5e;
    border-bottom: 1px solid #e8e8f0;
  }
  .items-table th.num,
  .items-table td.num {
    text-align: right;
  }
  .items-table th.unit-price,
  .items-table th.line-total {
    text-align: right;
    width: 80px;
  }
  .items-table th.qty {
    text-align: right;
    width: 50px;
  }
  .items-table tbody tr {
    border-bottom: 1px solid #f0f0f5;
  }
  .items-table tbody tr:last-child {
    border-bottom: 2px solid #1a1a2e;
  }
  .items-table td {
    padding: 10px 8px;
    vertical-align: top;
  }
  .item-cell { width: 100%; }
  .item-name {
    font-weight: 500;
    color: #1a1a2e;
    margin-bottom: 2px;
  }
  .modifier-row td {
    padding: 4px 8px 4px 24px !important;
    border-top: none !important;
    background: #fafafa;
  }
  .modifier-cell {
    font-size: 11px;
    color: #4a4a5e;
  }
  .modifier-cell .num {
    font-weight: 500;
    color: #1a1a2e;
    float: right;
  }
  .veg-badge {
    display: inline-block;
    font-size: 9px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 3px;
    background: #e8f5e9;
    color: #2e7d32;
    margin-left: 6px;
    vertical-align: middle;
  }
  .qty { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 500; color: #4a4a5e; }
  .unit-price { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #4a4a5e; }
  .line-total { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; color: #1a1a2e; }
  /* Totals */
  .totals {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .totals td {
    padding: 6px 8px;
    vertical-align: top;
  }
  .totals .label {
    text-align: left;
    color: #4a4a5e;
    font-weight: 500;
  }
  .totals .value {
    text-align: right;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 500;
    color: #1a1a2e;
    width: 120px;
  }
  .totals .subtotal-row td { border-top: 1px solid #e8e8f0; }
  .totals .divider td { border-top: 1px dashed #c8c8d8; }
  .totals .total-row td {
    border-top: 2px solid #1a1a2e;
    padding-top: 12px;
    font-size: 14px;
    font-weight: 700;
  }
  .totals .total-row .value { color: #1a1a2e; font-weight: 700; }
  .totals .discount .value { color: #c62828; }
  /* Payment Status */
  .payment-status {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    border-radius: 6px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  .status-paid {
    background: #e8f5e9;
    color: #2e7d32;
  }
  .status-pending {
    background: #fff8e1;
    color: #f57f17;
  }
  .payment-method {
    margin-top: 8px;
    font-size: 12px;
    color: #4a4a5e;
  }
  .payment-method strong { color: #1a1a2e; }
  /* Footer */
  .footer {
    margin-top: 28px;
    padding-top: 16px;
    border-top: 1px solid #e8e8f0;
    text-align: center;
    color: #6b6b80;
    font-size: 11px;
    line-height: 1.7;
  }
  .footer p { margin: 0 0 4px; }
  .footer .disclaimer {
    font-size: 10px;
    color: #8a8a9a;
  }
  /* Print button for screen */
  .print-btn {
    position: fixed;
    top: 16px;
    right: 16px;
    z-index: 100;
    padding: 10px 18px;
    background: #1a1a2e;
    color: #fff;
    border: none;
    border-radius: 6px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
    transition: background 0.2s, transform 0.1s;
  }
  .print-btn:hover { background: #33334d; }
  .print-btn:active { transform: scale(0.98); }
  @media print { .print-btn { display: none !important; } }
  /* Responsive */
  @media (max-width: 480px) {
    .receipt { padding: 16px; }
    .brand-name { font-size: 22px; }
    .items-table th, .items-table td { padding: 8px 6px; font-size: 11px; }
    .totals td { padding: 5px 6px; }
  }
</style>
</head>
<body>
  <button class="print-btn no-print" onclick="window.print()">Print / Save as PDF</button>
  <div class="receipt">
    <!-- Header -->
    <header class="header">
      <div class="brand">
        <div class="brand-name">${esc(doc.restaurantName)}</div>
        <div class="brand-tagline">Payment Receipt</div>
      </div>
      <div class="doc-info">
        <div class="doc-title">Receipt</div>
        <div class="doc-number">${esc(doc.documentNumber)}</div>
        <div class="doc-date">${issuedDate}</div>
        <div class="doc-time">${issuedTime}</div>
      </div>
    </header>

    <!-- Restaurant & Customer Details -->
    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 20px;">
      <div class="section">
        <div class="section-title">From</div>
        <div class="section-body">
          <p><strong>${esc(doc.restaurantName)}</strong></p>
        </div>
      </div>
      <div class="section">
        <div class="section-title">Billed To</div>
        <div class="section-body">
          <p><strong>${esc(doc.customerName)}</strong></p>
          <p>${esc(doc.addressText).replace(/\n/g, "<br>")}</p>
        </div>
      </div>
    </div>

    <!-- Items Table -->
    <table class="items-table" role="table">
      <thead>
        <tr>
          <th>Item</th>
          <th class="num qty">Qty</th>
          <th class="num unit-price">Unit Price</th>
          <th class="num line-total">Total</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>

    <!-- Totals -->
    <table class="totals" role="table">
      <tbody>
        <tr class="subtotal-row">
          <td class="label">Subtotal</td>
          <td class="value">${rupees(doc.subtotalCents)}</td>
        </tr>
        ${showDiscount ? `<tr><td class="label">Discount</td><td class="value discount">−${rupees(doc.discountCents)}</td></tr>` : ""}
        ${showDeliveryFee ? `<tr><td class="label">Delivery Fee</td><td class="value">${rupees(doc.deliveryFeeCents)}</td></tr>` : ""}
        ${showPlatformFee ? `<tr><td class="label">Platform Fee</td><td class="value">${rupees(doc.platformFeeCents)}</td></tr>` : ""}
        ${showTip ? `<tr><td class="label">Tip</td><td class="value">${rupees(doc.tipCents)}</td></tr>` : ""}
        <tr class="divider"><td></td><td></td></tr>
        <tr class="total-row">
          <td class="label">Total ${doc.paymentStatus.toUpperCase() === "PAID" ? "Paid" : "Payable"}</td>
          <td class="value">${rupees(doc.totalCents)}</td>
        </tr>
      </tbody>
    </table>

    <!-- Payment Status -->
    <div style="margin-top: 16px;">
      <span class="payment-status ${paymentStatusClass}">${paymentStatusLabel}</span>
      <div class="payment-method">
        <strong>Payment Method:</strong> ${esc(doc.paymentMethod)}
      </div>
    </div>

    <!-- Footer -->
    <footer class="footer">
      <p>Thank you for ordering from <strong>${esc(doc.restaurantName)}</strong>!</p>
      <p class="disclaimer">This is a platform payment receipt, not a GST tax invoice.</p>
      <p class="disclaimer">For support, contact us with your order code: <strong>${esc(doc.documentNumber)}</strong></p>
    </footer>
  </div>
</body>
</html>`;
}