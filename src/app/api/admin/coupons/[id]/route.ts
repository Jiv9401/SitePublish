import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { Coupon } from "@/types/database";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession();
    const { id } = await context.params;

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const patch: Partial<Coupon> = {};

    if (typeof body.is_active === "boolean") {
      patch.is_active = body.is_active;
    }
    if (typeof body.description === "string" && body.description.trim()) {
      patch.description = body.description.trim();
    }
    if (body.discount_type === "flat" || body.discount_type === "percent") {
      patch.discount_type = body.discount_type;
    }
    if (body.discount_value !== undefined) {
      const val = Math.round(Number(body.discount_value));
      if (Number.isFinite(val) && val > 0) {
        patch.discount_value = val;
      }
    }
    if (body.min_order_inr !== undefined) {
      const val = Math.round(Number(body.min_order_inr));
      if (Number.isFinite(val) && val >= 0) {
        patch.min_order_inr = val;
      }
    }
    if (body.max_discount_inr !== undefined) {
      patch.max_discount_inr =
        body.max_discount_inr === null || body.max_discount_inr === ""
          ? null
          : Math.max(0, Math.round(Number(body.max_discount_inr)));
    }
    if (body.usage_limit !== undefined) {
      patch.usage_limit =
        body.usage_limit === null || body.usage_limit === ""
          ? null
          : Math.max(1, Math.round(Number(body.usage_limit)));
    }
    if (body.expires_at !== undefined) {
      patch.expires_at =
        typeof body.expires_at === "string" && body.expires_at.trim()
          ? body.expires_at.trim()
          : null;
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json(
        { error: "No valid coupon fields provided." },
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

      const { data: coupon, error } = await admin
        .from("coupons")
        .update(patch)
        .eq("id", id)
        .select("*")
        .maybeSingle();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      if (!coupon) {
        return NextResponse.json(
          { error: "Coupon not found." },
          { status: 404 }
        );
      }

      return NextResponse.json({ coupon });
    }

    const demoStore = getDemoStoreMutable();
    const coupon = demoStore.coupons.find((c) => c.id === id);
    if (!coupon) {
      return NextResponse.json(
        { error: "Coupon not found." },
        { status: 404 }
      );
    }

    Object.assign(coupon, patch);
    return NextResponse.json({ coupon });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to update coupon.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
