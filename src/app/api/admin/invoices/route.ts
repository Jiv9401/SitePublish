import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable, recordAdminActivity } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { ManualInvoice, ManualInvoiceItem } from "@/types/database";

const VALID_DOC_TYPES = new Set(["invoice", "quotation"]);
const VALID_STATUSES = new Set(["draft", "sent", "paid"]);

function generateInvoiceNumber(docType: "invoice" | "quotation"): string {
  const year = new Date().getFullYear();
  const prefix = docType === "quotation" ? "JIV-QUO" : "JIV-INV";
  const suffix = `${Date.now().toString().slice(-3)}${randomBytes(1)
    .toString("hex")
    .toUpperCase()}`;
  return `${prefix}-${year}-${suffix}`;
}

export async function POST(request: NextRequest) {
  try {
    const session = await requireStaffSession();

    let body: {
      doc_type?: unknown;
      invoice_number?: unknown;
      customer_name?: unknown;
      customer_phone?: unknown;
      customer_email?: unknown;
      shipping_state?: unknown;
      items?: unknown;
      discount_inr?: unknown;
      status?: unknown;
      notes?: unknown;
    };

    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const docTypeRaw =
      typeof body.doc_type === "string" ? body.doc_type.trim() : "invoice";
    const docType: "invoice" | "quotation" = VALID_DOC_TYPES.has(docTypeRaw)
      ? (docTypeRaw as "invoice" | "quotation")
      : "invoice";

    const customerName =
      typeof body.customer_name === "string" ? body.customer_name.trim() : "";
    const customerPhone =
      typeof body.customer_phone === "string" ? body.customer_phone.trim() : "";
    if (!customerName) {
      return NextResponse.json(
        { error: "customer_name is required." },
        { status: 400 }
      );
    }
    if (!customerPhone) {
      return NextResponse.json(
        { error: "customer_phone is required." },
        { status: 400 }
      );
    }

    if (!Array.isArray(body.items) || body.items.length === 0) {
      return NextResponse.json(
        { error: "At least one line item is required." },
        { status: 400 }
      );
    }

    const normalizedItems: ManualInvoiceItem[] = [];
    for (const rawItem of body.items) {
      if (!rawItem || typeof rawItem !== "object") {
        return NextResponse.json(
          { error: "Each item must be a valid object." },
          { status: 400 }
        );
      }
      const obj = rawItem as Record<string, unknown>;
      const title = typeof obj.title === "string" ? obj.title.trim() : "";
      const sku =
        typeof obj.sku === "string" && obj.sku.trim()
          ? obj.sku.trim().toUpperCase()
          : "JIV-CUSTOM";
      const qty = Math.max(1, Math.round(Number(obj.qty ?? 1) || 1));
      const unitPriceInr = Math.max(
        0,
        Math.round(Number(obj.unit_price_inr ?? 0) || 0)
      );
      const gstRatePercent = Math.max(
        0,
        Number(obj.gst_rate_percent ?? 5) || 0
      );

      if (!title || unitPriceInr <= 0) {
        return NextResponse.json(
          { error: "Each item requires a title and positive unit_price_inr." },
          { status: 400 }
        );
      }

      normalizedItems.push({
        title,
        sku,
        qty,
        unit_price_inr: unitPriceInr,
        gst_rate_percent: gstRatePercent,
      });
    }

    const subtotalInr = normalizedItems.reduce(
      (sum, item) => sum + Math.round(item.qty * item.unit_price_inr),
      0
    );
    const rawDiscount = Math.max(0, Math.round(Number(body.discount_inr ?? 0) || 0));
    const discountInr = Math.min(subtotalInr, rawDiscount);
    const totalInr = Math.max(0, subtotalInr - discountInr);

    // Inclusive GST calculation across line items net of proportional discount
    const gstTotalInr = normalizedItems.reduce((sum, item) => {
      const lineGross = item.qty * item.unit_price_inr;
      const lineShare = subtotalInr > 0 ? lineGross / subtotalInr : 0;
      const netLine = Math.max(0, lineGross - discountInr * lineShare);
      const rate = item.gst_rate_percent;
      const lineGst = rate > 0 ? (netLine * rate) / (100 + rate) : 0;
      return sum + Math.round(lineGst);
    }, 0);

    const statusRaw =
      typeof body.status === "string" ? body.status.trim() : "draft";
    const status: ManualInvoice["status"] = VALID_STATUSES.has(statusRaw)
      ? (statusRaw as ManualInvoice["status"])
      : "draft";

    const invoiceNumber =
      typeof body.invoice_number === "string" && body.invoice_number.trim()
        ? body.invoice_number.trim().toUpperCase()
        : generateInvoiceNumber(docType);

    const customerEmail =
      typeof body.customer_email === "string" ? body.customer_email.trim() : "";
    const shippingState =
      typeof body.shipping_state === "string" && body.shipping_state.trim()
        ? body.shipping_state.trim()
        : "Maharashtra";
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    const nowIso = new Date().toISOString();

    let savedInvoice: ManualInvoice;

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data, error } = await admin
        .from("manual_invoices")
        .insert({
          invoice_number: invoiceNumber,
          doc_type: docType,
          customer_name: customerName,
          customer_phone: customerPhone,
          customer_email: customerEmail,
          shipping_state: shippingState,
          items: normalizedItems,
          subtotal_inr: subtotalInr,
          discount_inr: discountInr,
          gst_total_inr: gstTotalInr,
          total_inr: totalInr,
          status,
          notes,
        })
        .select("*")
        .single();

      if (error || !data) {
        return NextResponse.json(
          { error: error?.message ?? "Failed to create invoice." },
          { status: 500 }
        );
      }
      savedInvoice = data as ManualInvoice;
    } else {
      savedInvoice = {
        id: `inv-${randomUUID().slice(0, 8)}`,
        invoice_number: invoiceNumber,
        doc_type: docType,
        customer_name: customerName,
        customer_phone: customerPhone,
        customer_email: customerEmail,
        shipping_state: shippingState,
        items: normalizedItems,
        subtotal_inr: subtotalInr,
        discount_inr: discountInr,
        gst_total_inr: gstTotalInr,
        total_inr: totalInr,
        status,
        notes,
        created_at: nowIso,
      };
      getDemoStoreMutable().manualInvoices.unshift(savedInvoice);
    }

    await recordAdminActivity({
      actor_email: session.email ?? "admin@jivfashion.in",
      action:
        docType === "quotation" ? "created_quotation" : "created_manual_invoice",
      section: "Invoices & Quotations",
      detail: `Created ${docType} ${savedInvoice.invoice_number} for ${customerName} (₹${totalInr.toLocaleString("en-IN")}).`,
    });

    return NextResponse.json({ invoice: savedInvoice }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to create invoice.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
