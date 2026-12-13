import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export async function POST(request: NextRequest) {
  try {
    await requireStaffSession();

    let body: { entryId?: unknown; reconciled?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const entryId =
      typeof body.entryId === "string" ? body.entryId.trim() : "";
    if (!entryId || typeof body.reconciled !== "boolean") {
      return NextResponse.json(
        { error: "entryId (string) and reconciled (boolean) are required." },
        { status: 400 }
      );
    }

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data: entry, error } = await admin
        .from("accounting_ledger")
        .update({ reconciled: body.reconciled })
        .eq("id", entryId)
        .select("*")
        .maybeSingle();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      if (!entry) {
        return NextResponse.json(
          { error: "Ledger entry not found." },
          { status: 404 }
        );
      }

      return NextResponse.json({ entry });
    }

    const demoStore = getDemoStoreMutable();
    const entry = demoStore.ledger.find((e) => e.id === entryId);
    if (!entry) {
      return NextResponse.json(
        { error: "Ledger entry not found." },
        { status: 404 }
      );
    }

    entry.reconciled = body.reconciled;
    return NextResponse.json({ entry });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to reconcile ledger entry.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
