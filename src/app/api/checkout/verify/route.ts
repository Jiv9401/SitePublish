import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable } from "@/lib/data/store";
import {
  isRazorpayConfigured,
  verifyRazorpayPaymentSignature,
} from "@/lib/payments/razorpay";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { AccountingLedgerEntry, AnalyticsEvent, Order } from "@/types/database";

function buildOrderLedgerRows(
  order: Order,
  nowIso: string
): Omit<AccountingLedgerEntry, "id" | "created_at">[] {
  const entryDate = nowIso.slice(0, 10);
  const state = order.shipping_address?.state?.trim() || "India";
  const isMH =
    state.toLowerCase() === "maharashtra" || state.toLowerCase() === "mh";
  const totalGst =
    (order.cgst_inr ?? 0) + (order.sgst_inr ?? 0) + (order.igst_inr ?? 0);

  const items = order.items ?? [];
  const itemSummary =
    items.length > 0
      ? items
          .map((item) =>
            item.quantity > 1 ? `${item.title} ×${item.quantity}` : item.title
          )
          .join(", ")
          .slice(0, 120)
      : "Couture Drape";

  const skuSummary =
    items.length > 0
      ? items.map((item) => item.sku).join(", ").slice(0, 120)
      : order.order_number;

  const totalCogs = items.reduce(
    (sum, item) => sum + Math.round((item.unit_cogs_inr ?? 0) * item.quantity),
    0
  );

  // Razorpay MDR: 2% + 18% GST on gateway fee
  const baseMdr = Math.round(order.total_inr * 0.02);
  const mdrGst = Math.round(baseMdr * 0.18);
  const totalGatewayFee = baseMdr + mdrGst;

  return [
    {
      entry_date: entryDate,
      order_id: order.id,
      order_number: order.order_number,
      entry_type: "sale_revenue",
      category: isMH
        ? "Retail Sales (Intrastate MH)"
        : `Retail Sales (Interstate ${state})`,
      description: `Order ${order.order_number} — ${itemSummary}`,
      credit_inr: order.total_inr,
      debit_inr: 0,
      gst_component_inr: totalGst,
      payment_mode: "razorpay",
      reconciled: false,
    },
    {
      entry_date: entryDate,
      order_id: order.id,
      order_number: order.order_number,
      entry_type: "payment_gateway_fee",
      category: "Razorpay MDR (2% + GST)",
      description: `Gateway settlement fee on ${order.order_number}`,
      credit_inr: 0,
      debit_inr: totalGatewayFee,
      gst_component_inr: mdrGst,
      payment_mode: "razorpay",
      reconciled: false,
    },
    {
      entry_date: entryDate,
      order_id: order.id,
      order_number: order.order_number,
      entry_type: "cogs_inventory",
      category: "Cost of Goods Sold",
      description: `Handloom weave cost — ${skuSummary}`,
      credit_inr: 0,
      debit_inr: totalCogs,
      gst_component_inr: 0,
      payment_mode: "internal",
      reconciled: false,
    },
  ];
}

export async function POST(request: NextRequest) {
  let body: {
    orderId?: unknown;
    razorpay_order_id?: unknown;
    razorpay_payment_id?: unknown;
    razorpay_signature?: unknown;
    demoBypass?: unknown;
  };

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { verified: false, error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
  const razorpayOrderId =
    typeof body.razorpay_order_id === "string"
      ? body.razorpay_order_id.trim()
      : "";
  const rawPaymentId =
    typeof body.razorpay_payment_id === "string"
      ? body.razorpay_payment_id.trim()
      : "";
  const razorpaySignature =
    typeof body.razorpay_signature === "string"
      ? body.razorpay_signature.trim()
      : "";
  const demoBypass = body.demoBypass === true;

  if (!orderId || !razorpayOrderId) {
    return NextResponse.json(
      { verified: false, error: "orderId and razorpay_order_id are required." },
      { status: 400 }
    );
  }

  let effectivePaymentId = rawPaymentId;

  if (demoBypass) {
    if (isRazorpayConfigured() || !razorpayOrderId.startsWith("order_demo_")) {
      return NextResponse.json(
        {
          verified: false,
          error: "Demo payment bypass is not permitted for live orders.",
        },
        { status: 403 }
      );
    }
    if (!effectivePaymentId) {
      effectivePaymentId = `pay_demo_${Date.now()}_${randomBytes(3).toString("hex")}`;
    }
  } else {
    if (!effectivePaymentId || !razorpaySignature) {
      return NextResponse.json(
        {
          verified: false,
          error: "razorpay_payment_id and razorpay_signature are required.",
        },
        { status: 400 }
      );
    }

    const isValid = verifyRazorpayPaymentSignature({
      razorpay_order_id: razorpayOrderId,
      razorpay_payment_id: effectivePaymentId,
      razorpay_signature: razorpaySignature,
    });

    if (!isValid) {
      return NextResponse.json(
        { verified: false, error: "Invalid Razorpay payment signature." },
        { status: 400 }
      );
    }
  }

  const nowIso = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      return NextResponse.json(
        { verified: false, error: "Supabase admin client not configured." },
        { status: 500 }
      );
    }

    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select("*, items:order_items(*)")
      .eq("id", orderId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { verified: false, error: fetchError.message },
        { status: 500 }
      );
    }

    const order = orderData as Order | null;
    if (!order) {
      return NextResponse.json(
        { verified: false, error: "Order not found." },
        { status: 404 }
      );
    }

    if (
      order.razorpay_order_id &&
      order.razorpay_order_id !== razorpayOrderId
    ) {
      return NextResponse.json(
        { verified: false, error: "Razorpay order ID mismatch." },
        { status: 400 }
      );
    }

    // Idempotent return if already captured & confirmed
    if (
      order.payment_status === "captured" &&
      ["confirmed", "packed", "shipped", "delivered"].includes(
        order.order_status
      )
    ) {
      return NextResponse.json({
        verified: true,
        orderNumber: order.order_number,
        orderId: order.id,
        paymentStatus: "captured",
        orderStatus: order.order_status,
      });
    }

    // Transition: pending -> paid -> confirmed
    const { error: paidError } = await admin
      .from("orders")
      .update({
        payment_status: "captured",
        order_status: "paid",
        razorpay_payment_id: effectivePaymentId,
        razorpay_signature: demoBypass ? "demo_bypass" : razorpaySignature,
      })
      .eq("id", order.id);

    if (paidError) {
      return NextResponse.json(
        { verified: false, error: paidError.message },
        { status: 500 }
      );
    }

    const { error: confirmError } = await admin
      .from("orders")
      .update({ order_status: "confirmed" })
      .eq("id", order.id);

    if (confirmError) {
      return NextResponse.json(
        { verified: false, error: confirmError.message },
        { status: 500 }
      );
    }

    // Decrement stock for each variant
    for (const item of order.items ?? []) {
      if (!item.variant_id) continue;
      const { data: variantRow } = await admin
        .from("product_variants")
        .select("stock_qty")
        .eq("id", item.variant_id)
        .maybeSingle();

      if (variantRow && typeof variantRow.stock_qty === "number") {
        const nextStock = Math.max(0, variantRow.stock_qty - item.quantity);
        await admin
          .from("product_variants")
          .update({ stock_qty: nextStock })
          .eq("id", item.variant_id);
      }
    }

    // Increment coupon usage count if applied
    if (order.coupon_code) {
      const { data: couponRow } = await admin
        .from("coupons")
        .select("id, used_count")
        .ilike("code", order.coupon_code)
        .maybeSingle();

      if (couponRow) {
        await admin
          .from("coupons")
          .update({ used_count: (couponRow.used_count ?? 0) + 1 })
          .eq("id", couponRow.id);
      }
    }

    // Idempotent ledger + analytics posting
    const { data: existingLedger } = await admin
      .from("accounting_ledger")
      .select("id")
      .eq("order_id", order.id)
      .eq("entry_type", "sale_revenue")
      .limit(1);

    if (!existingLedger || existingLedger.length === 0) {
      const entries = buildOrderLedgerRows(order, nowIso);
      await admin.from("accounting_ledger").insert(entries);

      await admin.from("analytics_events").insert({
        event_type: "purchase",
        product_id: order.items?.[0]?.product_id ?? null,
        collection_slug: null,
        session_id: `sess_${order.order_number}`,
        revenue_inr: order.total_inr,
        metadata: {
          order_number: order.order_number,
          item_count: order.items?.length ?? 0,
          payment_mode: demoBypass ? "demo" : "razorpay",
        },
      });
    }

    return NextResponse.json({
      verified: true,
      orderNumber: order.order_number,
      orderId: order.id,
      paymentStatus: "captured",
      orderStatus: "confirmed",
    });
  }

  // Demo Store mode
  const demoStore = getDemoStoreMutable();
  const order = demoStore.orders.find((o) => o.id === orderId);

  if (!order) {
    return NextResponse.json(
      { verified: false, error: "Order not found." },
      { status: 404 }
    );
  }

  if (order.razorpay_order_id && order.razorpay_order_id !== razorpayOrderId) {
    return NextResponse.json(
      { verified: false, error: "Razorpay order ID mismatch." },
      { status: 400 }
    );
  }

  if (
    order.payment_status === "captured" &&
    ["confirmed", "packed", "shipped", "delivered"].includes(order.order_status)
  ) {
    return NextResponse.json({
      verified: true,
      orderNumber: order.order_number,
      orderId: order.id,
      paymentStatus: "captured",
      orderStatus: order.order_status,
    });
  }

  order.payment_status = "captured";
  order.order_status = "paid";
  order.razorpay_payment_id = effectivePaymentId;
  order.order_status = "confirmed";
  order.updated_at = nowIso;

  // Decrement stock in demoStore.products
  for (const item of order.items) {
    const product = demoStore.products.find((p) => p.id === item.product_id);
    const variant = product?.variants.find((v) => v.id === item.variant_id);
    if (variant) {
      variant.stock_qty = Math.max(0, variant.stock_qty - item.quantity);
    }
  }

  // Increment coupon used_count in demoStore.coupons
  if (order.coupon_code) {
    const coupon = demoStore.coupons.find(
      (c) => c.code.toUpperCase() === order.coupon_code!.toUpperCase()
    );
    if (coupon) {
      coupon.used_count += 1;
    }
  }

  const hasRevenueLedger = demoStore.ledger.some(
    (entry) =>
      entry.order_id === order.id && entry.entry_type === "sale_revenue"
  );

  if (!hasRevenueLedger) {
    const entries: AccountingLedgerEntry[] = buildOrderLedgerRows(
      order,
      nowIso
    ).map((row) => ({
      ...row,
      id: randomUUID(),
      created_at: nowIso,
    }));
    demoStore.ledger.unshift(...entries);

    const firstProduct = demoStore.products.find(
      (p) => p.id === order.items[0]?.product_id
    );

    const analyticsEvent: AnalyticsEvent = {
      id: randomUUID(),
      event_type: "purchase",
      product_id: order.items[0]?.product_id ?? null,
      collection_slug: firstProduct?.collection_slug ?? null,
      session_id: `sess_${order.order_number}`,
      revenue_inr: order.total_inr,
      metadata: {
        order_number: order.order_number,
        item_count: order.items.length,
        payment_mode: demoBypass ? "demo" : "razorpay",
      },
      created_at: nowIso,
    };
    demoStore.analytics.unshift(analyticsEvent);
  }

  return NextResponse.json({
    verified: true,
    orderNumber: order.order_number,
    orderId: order.id,
    paymentStatus: "captured",
    orderStatus: "confirmed",
  });
}
