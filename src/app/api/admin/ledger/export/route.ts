import { NextResponse, connection } from "next/server";
import { getLedgerEntries } from "@/lib/data/store";
import { requireStaffSession } from "@/lib/supabase/auth";

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function GET() {
  try {
    await connection();
    await requireStaffSession();

    const entries = await getLedgerEntries();

    const headers = [
      "ID",
      "Entry Date",
      "Order Number",
      "Entry Type",
      "Category",
      "Description",
      "Credit (INR)",
      "Debit (INR)",
      "GST Component (INR)",
      "Payment Mode",
      "Reconciled",
      "Created At",
    ];

    const rows = entries.map((entry) => [
      entry.id,
      entry.entry_date,
      entry.order_number ?? "",
      entry.entry_type,
      entry.category,
      entry.description,
      entry.credit_inr,
      entry.debit_inr,
      entry.gst_component_inr,
      entry.payment_mode,
      entry.reconciled ? "Yes" : "No",
      entry.created_at,
    ]);

    const csv = [headers, ...rows]
      .map((row) => row.map(escapeCsvCell).join(","))
      .join("\r\n");

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="jiv-fashion-ledger.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to export ledger CSV.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
