/** GST-compliant tax invoice for customer download. */

import type { OrderItemSnapshot } from "@/db/schema";
import { orderItemLineTotalCents } from "@/db/schema";

export interface InvoiceOrder {
  code: string;
  createdAt: string;
  restaurantName: string;
  restaurantAddress: string;
  restaurantGstin: string;
  restaurantStateCode: string;
  hsnSacCode: string;
  customerName: string;
  customerAddress: string;
  customerGstin?: string;
  paymentStatus: string;
  paymentMethod: string;
  items: OrderItemSnapshot[];
  subtotalCents: number;
  discountCents: number;
  deliveryFeeCents: number;
  platformFeeCents: number;
  tipCents: number;
  taxableValueCents: number;
  cgstCents: number;
  sgstCents: number;
  igstCents: number;
  totalGstCents: number;
  totalCents: number;
  gstRateBps: number;
  placeOfSupplyState: string;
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
    documentNumber: `INV-${order.code}`,
    issuedAt: order.createdAt,
    restaurantName: order.restaurantName,
    restaurantAddress: order.restaurantAddress,
    restaurantGstin: order.restaurantGstin,
    restaurantStateCode: order.restaurantStateCode,
    hsnSacCode: order.hsnSacCode,
    customerName: order.customerName,
    customerAddress: order.customerAddress,
    customerGstin: order.customerGstin,
    paymentMethod: order.paymentMethod,
    lines,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    deliveryFeeCents: order.deliveryFeeCents,
    platformFeeCents: order.platformFeeCents,
    tipCents: order.tipCents,
    taxableValueCents: order.taxableValueCents,
    cgstCents: order.cgstCents,
    sgstCents: order.sgstCents,
    igstCents: order.igstCents,
    totalGstCents: order.totalGstCents,
    totalCents: order.totalCents,
    paymentStatus: order.paymentStatus,
    gstRateBps: order.gstRateBps,
    placeOfSupplyState: order.placeOfSupplyState,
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
            `<tr class="modifier-row"><td colspan="7" class="modifier-cell">+ ${esc(mod.name)} × ${mod.quantity} <span class="num">${rupees(mod.priceCents * mod.quantity)}</span></td></tr>`,
        )
        .join("");

      const vegBadge = line.isVeg
        ? '<span class="veg-badge" aria-label="Vegetarian">✓ Veg</span>'
        : "";

      const gstRate = doc.gstRateBps / 100; // e.g., 500 bps = 5%
      const isIntraState = doc.cgstCents > 0 || doc.sgstCents > 0;

      return `
        <tr class="item-row">
          <td class="item-cell">
            <div class="item-name">${esc(line.name)} ${vegBadge}</div>
            ${modifierRows}
          </td>
          <td class="num qty">${line.quantity}</td>
          <td class="num unit-price">${rupees(line.priceCents)}</td>
          <td class="num taxable-value">${rupees(line.amountCents)}</td>
          <td class="num gst-rate">${gstRate.toFixed(1)}%</td>
          <td class="num cgst">${doc.cgstCents > 0 ? rupees(Math.round(doc.cgstCents * (line.amountCents / doc.taxableValueCents))) : "—"}</td>
          <td class="num sgst">${doc.sgstCents > 0 ? rupees(Math.round(doc.sgstCents * (line.amountCents / doc.taxableValueCents))) : "—"}</td>
          <td class="num igst">${doc.igstCents > 0 ? rupees(Math.round(doc.igstCents * (line.amountCents / doc.taxableValueCents))) : "—"}</td>
          <td class="num line-total">${rupees(line.amountCents + Math.round((doc.totalGstCents || 0) * (line.amountCents / doc.taxableValueCents)))}</td>
        </tr>`;
    })
    .join("");

  const showDiscount = doc.discountCents > 0;
  const showTip = doc.tipCents > 0;
  const showPlatformFee = doc.platformFeeCents > 0;
  const showDeliveryFee = doc.deliveryFeeCents > 0;

  const paymentStatusClass = doc.paymentStatus.toUpperCase() === "PAID" ? "status-paid" : "status-pending";
  const paymentStatusLabel = doc.paymentStatus.toUpperCase() === "PAID" ? "Paid" : "Pending";

  const gstRatePercent = (doc.gstRateBps / 100).toFixed(1);
  const isIntraState = doc.cgstCents > 0 || doc.sgstCents > 0;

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
    font-size: 11px;
    line-height: 1.4;
    color: #1a1a2e;
    background: #fff;
    margin: 0;
    padding: 0;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  .invoice {
    max-width: 210mm;
    margin: 0 auto;
    padding: 20px 24px 28px;
  }
  /* Header */
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #1a1a2e;
    padding-bottom: 14px;
    margin-bottom: 16px;
  }
  .brand {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .brand-name {
    font-family: "Bricolage Grotesque", "Inter", sans-serif;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.5px;
    color: #1a1a2e;
  }
  .brand-tagline {
    font-size: 10px;
    color: #6b6b80;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.8px;
  }
  .doc-info {
    text-align: right;
    min-width: 160px;
  }
  .doc-title {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 1.2px;
    color: #6b6b80;
    margin-bottom: 4px;
  }
  .doc-number {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 15px;
    font-weight: 600;
    color: #1a1a2e;
    margin-bottom: 2px;
  }
  .doc-date {
    font-size: 11px;
    color: #4a4a5e;
  }
  .doc-time {
    font-size: 10px;
    color: #6b6b80;
  }
  /* Sections */
  .section {
    margin-bottom: 14px;
  }
  .section-title {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 1px;
    color: #6b6b80;
    margin-bottom: 6px;
    padding-bottom: 3px;
    border-bottom: 1px solid #e8e8f0;
  }
  .section-body {
    font-size: 11px;
    color: #1a1a2e;
    line-height: 1.5;
  }
  .section-body p { margin: 0 0 3px; }
  .section-body .label {
    font-weight: 600;
    color: #4a4a5e;
    display: inline-block;
    min-width: 70px;
  }
  /* Details Grid */
  .details-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
    margin-bottom: 16px;
  }
  .detail-box {
    border: 1px solid #e8e8f0;
    border-radius: 6px;
    padding: 10px 12px;
  }
  .detail-box .label {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: #6b6b80;
    margin-bottom: 4px;
  }
  .detail-box .value {
    font-size: 11px;
    font-weight: 500;
    color: #1a1a2e;
  }
  /* Items Table */
  .items-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 12px;
    font-size: 11px;
  }
  .items-table thead {
    background: #f5f5f8;
    border-bottom: 2px solid #1a1a2e;
  }
  .items-table th {
    text-align: left;
    padding: 8px 6px;
    font-weight: 600;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: #4a4a5e;
    border-bottom: 1px solid #e8e8f0;
  }
  .items-table th.num,
  .items-table td.num {
    text-align: right;
  }
  .items-table th.qty { width: 40px; }
  .items-table th.unit-price { width: 70px; }
  .items-table th.taxable-value { width: 75px; }
  .items-table th.gst-rate { width: 55px; }
  .items-table th.cgst,
  .items-table th.sgst,
  .items-table th.igst { width: 60px; }
  .items-table th.line-total { width: 80px; }
  .items-table tbody tr {
    border-bottom: 1px solid #f0f0f5;
  }
  .items-table tbody tr:last-child {
    border-bottom: 2px solid #1a1a2e;
  }
  .items-table td {
    padding: 8px 6px;
    vertical-align: top;
  }
  .item-cell { width: 100%; }
  .item-name {
    font-weight: 500;
    color: #1a1a2e;
    margin-bottom: 2px;
  }
  .modifier-row td {
    padding: 3px 6px 3px 20px !important;
    border-top: none !important;
    background: #fafafa;
  }
  .modifier-cell {
    font-size: 10px;
    color: #4a4a5e;
  }
  .modifier-cell .num {
    font-weight: 500;
    color: #1a1a2e;
    float: right;
  }
  .veg-badge {
    display: inline-block;
    font-size: 8px;
    font-weight: 700;
    padding: 1px 5px;
    border-radius: 3px;
    background: #e8f5e9;
    color: #2e7d32;
    margin-left: 5px;
    vertical-align: middle;
  }
  .qty { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 500; color: #4a4a5e; }
  .unit-price { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #4a4a5e; }
  .taxable-value { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #4a4a5e; }
  .gst-rate { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #4a4a5e; font-weight: 500; }
  .cgst, .sgst, .igst { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #1a1a2e; font-weight: 500; }
  .line-total { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; color: #1a1a2e; }
  /* Totals */
  .totals {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
    margin-bottom: 12px;
  }
  .totals td {
    padding: 5px 8px;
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
    width: 130px;
  }
  .totals .subtotal-row td { border-top: 1px solid #e8e8f0; }
  .totals .divider td { border-top: 1px dashed #c8c8d8; }
  .totals .total-row td {
    border-top: 2px solid #1a1a2e;
    padding-top: 10px;
    font-size: 13px;
    font-weight: 700;
  }
  .totals .total-row .value { color: #1a1a2e; font-weight: 700; }
  .totals .discount .value { color: #c62828; }
  .totals .gst-row .value { color: #2e7d32; }
  /* GST Summary */
  .gst-summary {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
    margin-bottom: 16px;
  }
  .gst-summary th {
    text-align: left;
    padding: 6px 8px;
    font-weight: 600;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: #4a4a5e;
    border-bottom: 1px solid #e8e8f0;
    background: #f5f5f8;
  }
  .gst-summary td {
    padding: 5px 8px;
    border-bottom: 1px solid #f0f0f5;
  }
  .gst-summary td.num { text-align: right; }
  .gst-summary tr:last-child td { border-bottom: 2px solid #1a1a2e; }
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
    font-size: 11px;
    color: #4a4a5e;
  }
  .payment-method strong { color: #1a1a2e; }
  /* Footer */
  .footer {
    margin-top: 24px;
    padding-top: 14px;
    border-top: 1px solid #e8e8f0;
    text-align: center;
    color: #6b6b80;
    font-size: 10px;
    line-height: 1.6;
  }
  .footer p { margin: 0 0 3px; }
  .footer .disclaimer {
    font-size: 9px;
    color: #8a8a9a;
  }
  /* Print button for screen */
  .print-btn {
    position: fixed;
    top: 12px;
    right: 12px;
    z-index: 100;
    padding: 8px 16px;
    background: #1a1a2e;
    color: #fff;
    border: none;
    border-radius: 5px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 3px 10px rgba(0,0,0,0.15);
    transition: background 0.2s, transform 0.1s;
  }
  .print-btn:hover { background: #33334d; }
  .print-btn:active { transform: scale(0.98); }
  @media print { .print-btn { display: none !important; } }
  /* Responsive */
  @media (max-width: 480px) {
    .invoice { padding: 14px; }
    .brand-name { font-size: 20px; }
    .items-table th, .items-table td { padding: 6px 4px; font-size: 10px; }
    .totals td { padding: 4px 6px; }
    .details-grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
  <button class="print-btn no-print" onclick="window.print()">Print / Save as PDF</button>
  <div class="invoice">
    <!-- Header -->
    <header class="header">
      <div class="brand">
        <div class="brand-name">${esc(doc.restaurantName)}</div>
        <div class="brand-tagline">Tax Invoice</div>
      </div>
      <div class="doc-info">
        <div class="doc-title">Tax Invoice</div>
        <div class="doc-number">${esc(doc.documentNumber)}</div>
        <div class="doc-date">${issuedDate}</div>
        <div class="doc-time">${issuedTime}</div>
      </div>
    </header>

    <!-- Restaurant Details -->
    <div class="details-grid">
      <div class="detail-box">
        <div class="label">Supplier (Restaurant)</div>
        <div class="value"><strong>${esc(doc.restaurantName)}</strong></div>
        <div class="value">${esc(doc.restaurantAddress)}</div>
        <div class="value">GSTIN: ${esc(doc.restaurantGstin || "Not registered")}</div>
        <div class="value">State: ${esc(doc.restaurantStateCode || "—")}</div>
      </div>
      <div class="detail-box">
        <div class="label">Recipient (Customer)</div>
        <div class="value"><strong>${esc(doc.customerName)}</strong></div>
        <div class="value">${esc(doc.customerAddress).replace(/\n/g, "<br>")}</div>
        ${doc.customerGstin ? `<div class="value">GSTIN: ${esc(doc.customerGstin)}</div>` : ""}
      </div>
    </div>

    <!-- Invoice Metadata -->
    <div class="details-grid">
      <div class="detail-box">
        <div class="label">Invoice Details</div>
        <div class="value">HSN/SAC: ${esc(doc.hsnSacCode)}</div>
        <div class="value">Place of Supply: ${esc(doc.placeOfSupplyState || "—")}</div>
        <div class="value">GST Rate: ${gstRatePercent}%</div>
        <div class="value">${isIntraState ? "Intra-state (CGST + SGST)" : "Inter-state (IGST)"}</div>
      </div>
      <div class="detail-box">
        <div class="label">Payment</div>
        <div class="value">Method: ${esc(doc.paymentMethod)}</div>
        <div class="value">Status: <span class="payment-status ${paymentStatusClass}">${paymentStatusLabel}</span></div>
      </div>
    </div>

    <!-- Items Table -->
    <table class="items-table" role="table">
      <thead>
        <tr>
          <th>Item</th>
          <th class="num qty">Qty</th>
          <th class="num unit-price">Unit Price</th>
          <th class="num taxable-value">Taxable Value</th>
          <th class="num gst-rate">GST Rate</th>
          <th class="num cgst">CGST</th>
          <th class="num sgst">SGST</th>
          <th class="num igst">IGST</th>
          <th class="num line-total">Total</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>

    <!-- GST Summary -->
    <table class="gst-summary" role="table">
      <thead>
        <tr>
          <th>Tax Head</th>
          <th class="num">Rate</th>
          <th class="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${isIntraState ? `
        <tr>
          <td>CGST</td>
          <td class="num">${gstRatePercent}%</td>
          <td class="num">${rupees(doc.cgstCents)}</td>
        </tr>
        <tr>
          <td>SGST</td>
          <td class="num">${gstRatePercent}%</td>
          <td class="num">${rupees(doc.sgstCents)}</td>
        </tr>` : `
        <tr>
          <td>IGST</td>
          <td class="num">${gstRatePercent}%</td>
          <td class="num">${rupees(doc.igstCents)}</td>
        </tr>`}
        <tr>
          <td><strong>Total GST</strong></td>
          <td class="num"><strong>${gstRatePercent}%</strong></td>
          <td class="num"><strong>${rupees(doc.totalGstCents)}</strong></td>
        </tr>
      </tbody>
    </table>

    <!-- Totals -->
    <table class="totals" role="table">
      <tbody>
        <tr class="subtotal-row">
          <td class="label">Subtotal (Food + Modifiers)</td>
          <td class="value">${rupees(doc.subtotalCents)}</td>
        </tr>
        ${showDiscount ? `<tr class="discount"><td class="label">Less: Discount</td><td class="value discount">−${rupees(doc.discountCents)}</td></tr>` : ""}
        ${showDeliveryFee ? `<tr><td class="label">Delivery Fee</td><td class="value">${rupees(doc.deliveryFeeCents)}</td></tr>` : ""}
        ${showPlatformFee ? `<tr><td class="label">Platform Fee</td><td class="value">${rupees(doc.platformFeeCents)}</td></tr>` : ""}
        ${showTip ? `<tr><td class="label">Tip</td><td class="value">${rupees(doc.tipCents)}</td></tr>` : ""}
        <tr class="divider"><td></td><td></td></tr>
        <tr class="gst-row">
          <td class="label">Taxable Value</td>
          <td class="value">${rupees(doc.taxableValueCents)}</td>
        </tr>
        <tr class="gst-row">
          <td class="label">Total GST</td>
          <td class="value">${rupees(doc.totalGstCents)}</td>
        </tr>
        <tr class="divider"><td></td><td></td></tr>
        <tr class="total-row">
          <td class="label">Invoice Total ${doc.paymentStatus.toUpperCase() === "PAID" ? "Paid" : "Payable"}</td>
          <td class="value">${rupees(doc.totalCents)}</td>
        </tr>
      </tbody>
    </table>

    <!-- Footer -->
    <footer class="footer">
      <p>Thank you for ordering from <strong>${esc(doc.restaurantName)}</strong>!</p>
      <p class="disclaimer">This is a GST-compliant tax invoice generated on behalf of the restaurant.</p>
      <p class="disclaimer">For support, contact us with your order code: <strong>${esc(doc.documentNumber)}</strong></p>
    </footer>
  </div>
</body>
</html>`;
}