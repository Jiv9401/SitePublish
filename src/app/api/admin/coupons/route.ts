import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { Coupon } from "@/types/database";

export async function POST(request: NextRequest) {
  try {
    await requireStaffSession();

    let body: {
      code?: unknown;
      description?: unknown;
      discount_type?: unknown;
      discount_value?: unknown;
      min_order_inr?: unknown;
      max_discount_inr?: unknown;
      usage_limit?: unknown;
      is_active?: unknown;
      expires_at?: unknown;
    };

    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const code =
      typeof body.code === "string"
        ? body.code.trim().toUpperCase().replace(/\s+/g, "")
        : "";
    if (!code) {
      return NextResponse.json(
        { error: "Coupon code is required." },
        { status: 400 }
      );
    }

    const discountType: Coupon["discount_type"] =
      body.discount_type === "flat" ? "flat" : "percent";
    const discountValue = Math.round(Number(body.discount_value));
    if (!Number.isFinite(discountValue) || discountValue <= 0) {
      return NextResponse.json(
        { error: "discount_value must be greater than 0." },
        { status: 400 }
      );
    }
    if (discountType === "percent" && discountValue > 100) {
      return NextResponse.json(
        { error: "Percentage discount cannot exceed 100%." },
        { status: 400 }
      );
    }

    const minOrderInr = Math.max(0, Math.round(Number(body.min_order_inr) || 0));
    const maxDiscountInr =
      body.max_discount_inr !== null &&
      body.max_discount_inr !== undefined &&
      body.max_discount_inr !== ""
        ? Math.max(0, Math.round(Number(body.max_discount_inr)))
        : null;
    const usageLimit =
      body.usage_limit !== null &&
      body.usage_limit !== undefined &&
      body.usage_limit !== ""
        ? Math.max(1, Math.round(Number(body.usage_limit)))
        : null;
    const isActive =
      body.is_active === undefined ? true : Boolean(body.is_active);
    const expiresAt =
      typeof body.expires_at === "string" && body.expires_at.trim()
        ? body.expires_at.trim()
        : null;
    const description =
      typeof body.description === "string" && body.description.trim()
        ? body.description.trim()
        : discountType === "percent"
          ? `${discountValue}% privilege on orders above ₹${minOrderInr.toLocaleString("en-IN")}`
          : `₹${discountValue.toLocaleString("en-IN")} off on orders above ₹${minOrderInr.toLocaleString("en-IN")}`;

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data: existing } = await admin
        .from("coupons")
        .select("id")
        .ilike("code", code)
        .maybeSingle();

      if (existing) {
        return NextResponse.json(
          { error: `Coupon code "${code}" already exists.` },
          { status: 409 }
        );
      }

      const { data: coupon, error } = await admin
        .from("coupons")
        .insert({
          code,
          description,
          discount_type: discountType,
          discount_value: discountValue,
          min_order_inr: minOrderInr,
          max_discount_inr: maxDiscountInr,
          usage_limit: usageLimit,
          used_count: 0,
          is_active: isActive,
          expires_at: expiresAt,
        })
        .select("*")
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      return NextResponse.json({ coupon }, { status: 201 });
    }

    const demoStore = getDemoStoreMutable();
    if (
      demoStore.coupons.some((c) => c.code.toUpperCase() === code.toUpperCase())
    ) {
      return NextResponse.json(
        { error: `Coupon code "${code}" already exists.` },
        { status: 409 }
      );
    }

    const coupon: Coupon = {
      id: `cpn-${randomUUID().slice(0, 8)}`,
      code,
      description,
      discount_type: discountType,
      discount_value: discountValue,
      min_order_inr: minOrderInr,
      max_discount_inr: maxDiscountInr,
      usage_limit: usageLimit,
      used_count: 0,
      is_active: isActive,
      expires_at: expiresAt,
    };

    demoStore.coupons.unshift(coupon);
    return NextResponse.json({ coupon }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to create coupon.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
