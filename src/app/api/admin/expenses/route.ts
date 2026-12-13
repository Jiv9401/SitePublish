import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type {
  AccountingLedgerEntry,
  BusinessExpense,
} from "@/types/database";

const VALID_EXPENSE_CATEGORIES: ReadonlySet<BusinessExpense["category"]> =
  new Set([
    "Weaver / Karigar Payout",
    "Packaging & Luxury Boxes",
    "Marketing & Lookbook Shoot",
    "Logistics & Insurance",
    "Atelier Operations",
  ]);

export async function POST(request: NextRequest) {
  try {
    await requireStaffSession();

    let body: {
      expense_date?: unknown;
      vendor_name?: unknown;
      category?: unknown;
      invoice_number?: unknown;
      amount_inr?: unknown;
      gst_input_credit_inr?: unknown;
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

    const vendorName =
      typeof body.vendor_name === "string" ? body.vendor_name.trim() : "";
    if (!vendorName) {
      return NextResponse.json(
        { error: "vendor_name is required." },
        { status: 400 }
      );
    }

    const categoryRaw =
      typeof body.category === "string" ? body.category.trim() : "";
    if (
      !VALID_EXPENSE_CATEGORIES.has(
        categoryRaw as BusinessExpense["category"]
      )
    ) {
      return NextResponse.json(
        { error: "Invalid expense category." },
        { status: 400 }
      );
    }
    const category = categoryRaw as BusinessExpense["category"];

    const amountInr = Math.round(Number(body.amount_inr));
    if (!Number.isFinite(amountInr) || amountInr <= 0) {
      return NextResponse.json(
        { error: "amount_inr must be greater than 0." },
        { status: 400 }
      );
    }

    const gstInputCreditInr =
      body.gst_input_credit_inr !== undefined
        ? Math.max(0, Math.round(Number(body.gst_input_credit_inr) || 0))
        : 0;

    const nowIso = new Date().toISOString();
    const expenseDate =
      typeof body.expense_date === "string" && body.expense_date.trim()
        ? body.expense_date.trim().slice(0, 10)
        : nowIso.slice(0, 10);

    const invoiceNumber =
      typeof body.invoice_number === "string" && body.invoice_number.trim()
        ? body.invoice_number.trim()
        : null;

    const status: BusinessExpense["status"] =
      body.status === "pending_approval" ? "pending_approval" : "paid";

    const notes =
      typeof body.notes === "string" && body.notes.trim()
        ? body.notes.trim()
        : null;

    const ledgerEntryType =
      category === "Weaver / Karigar Payout"
        ? "weaver_payout"
        : "operating_expense";

    const ledgerDescription = `${vendorName}${
      invoiceNumber ? ` (${invoiceNumber})` : ""
    }${notes ? ` — ${notes}` : ""}`;

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data: expense, error: expError } = await admin
        .from("business_expenses")
        .insert({
          expense_date: expenseDate,
          vendor_name: vendorName,
          category,
          invoice_number: invoiceNumber,
          amount_inr: amountInr,
          gst_input_credit_inr: gstInputCreditInr,
          status,
          notes,
        })
        .select("*")
        .single();

      if (expError || !expense) {
        return NextResponse.json(
          { error: expError?.message ?? "Failed to record expense." },
          { status: 500 }
        );
      }

      const { data: ledgerEntry, error: ledgerError } = await admin
        .from("accounting_ledger")
        .insert({
          entry_date: expenseDate,
          order_id: null,
          order_number: invoiceNumber,
          entry_type: ledgerEntryType,
          category,
          description: ledgerDescription,
          credit_inr: 0,
          debit_inr: amountInr,
          gst_component_inr: gstInputCreditInr,
          payment_mode: "bank_transfer",
          reconciled: status === "paid",
        })
        .select("*")
        .single();

      if (ledgerError) {
        return NextResponse.json(
          { error: ledgerError.message },
          { status: 500 }
        );
      }

      return NextResponse.json(
        { expense, ledgerEntry },
        { status: 201 }
      );
    }

    const demoStore = getDemoStoreMutable();

    const expense: BusinessExpense = {
      id: `exp-${randomUUID().slice(0, 8)}`,
      expense_date: expenseDate,
      vendor_name: vendorName,
      category,
      invoice_number: invoiceNumber,
      amount_inr: amountInr,
      gst_input_credit_inr: gstInputCreditInr,
      status,
      notes,
      created_at: nowIso,
    };

    const ledgerEntry: AccountingLedgerEntry = {
      id: `led-${randomUUID().slice(0, 8)}`,
      entry_date: expenseDate,
      order_id: null,
      order_number: invoiceNumber,
      entry_type: ledgerEntryType,
      category,
      description: ledgerDescription,
      credit_inr: 0,
      debit_inr: amountInr,
      gst_component_inr: gstInputCreditInr,
      payment_mode: "bank_transfer",
      reconciled: status === "paid",
      created_at: nowIso,
    };

    demoStore.expenses.unshift(expense);
    demoStore.ledger.unshift(ledgerEntry);

    return NextResponse.json({ expense, ledgerEntry }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to create business expense.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
