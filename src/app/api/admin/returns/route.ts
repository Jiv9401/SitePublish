import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable, recordAdminActivity } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { ReturnExchangeRequest } from "@/types/database";

const VALID_RETURN_STATUSES: ReadonlySet<ReturnExchangeRequest["status"]> =
  new Set(["requested", "approved", "pickup_scheduled", "completed", "rejected"]);

export async function PATCH(request: NextRequest) {
  try {
    const session = await requireStaffSession();

    let body: {
      id?: unknown;
      status?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const id = typeof body.id === "string" ? body.id.trim() : "";
    const nextStatus =
      typeof body.status === "string"
        ? (body.status.trim() as ReturnExchangeRequest["status"])
        : null;

    if (!id) {
      return NextResponse.json(
        { error: "Return request id is required." },
        { status: 400 }
      );
    }

    if (!nextStatus || !VALID_RETURN_STATUSES.has(nextStatus)) {
      return NextResponse.json(
        { error: "Valid return/exchange status is required." },
        { status: 400 }
      );
    }

    let updated: ReturnExchangeRequest;

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data, error } = await admin
        .from("return_requests")
        .update({ status: nextStatus })
        .eq("id", id)
        .select("*")
        .maybeSingle();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      if (!data) {
        return NextResponse.json(
          { error: "Return/exchange request not found." },
          { status: 404 }
        );
      }
      updated = data as ReturnExchangeRequest;
    } else {
      const demoStore = getDemoStoreMutable();
      const found = demoStore.returnRequests.find((r) => r.id === id);
      if (!found) {
        return NextResponse.json(
          { error: "Return/exchange request not found." },
          { status: 404 }
        );
      }
      found.status = nextStatus;
      updated = found;
    }

    await recordAdminActivity({
      actor_email: session.email ?? "admin@jivfashion.in",
      action: "updated_return_request",
      section: "Returns & Exchanges",
      detail: `Marked ${updated.request_type} request for ${updated.order_number} (${updated.customer_name}) as "${nextStatus}".`,
    });

    return NextResponse.json({ returnRequest: updated });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to update return request.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
