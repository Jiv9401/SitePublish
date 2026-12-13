import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  extractPhoneLast10,
  getCustomerSessionFromCookies,
  normalizeIndianPhone,
} from "@/lib/auth/customer-session";
import { getBlockedNumbers, getDemoStoreMutable } from "@/lib/data/store";
import {
  calculateOrderTotals,
  type CheckoutLineInput,
} from "@/lib/payments/pricing";
import {
  createRazorpayOrder,
  getRazorpayPublicKey,
  isRazorpayConfigured,
} from "@/lib/payments/razorpay";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Order, OrderItem, ShippingAddress } from "@/types/database";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function pickNonEmptyString(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return "";
}

function parseShippingAddress(raw: unknown): {
  address?: ShippingAddress;
  error?: string;
} {
  if (!raw || typeof raw !== "object") {
    return { error: "Shipping address is required." };
  }

  const obj = raw as Record<string, unknown>;
  const full_name = pickNonEmptyString(obj.full_name, obj.fullName, obj.name);
  const email = pickNonEmptyString(obj.email).toLowerCase();
  const phone = pickNonEmptyString(obj.phone);
  const line1 = pickNonEmptyString(obj.line1, obj.addressLine1);
  const line2 = pickNonEmptyString(obj.line2, obj.addressLine2);
  const city = pickNonEmptyString(obj.city);
  const state = pickNonEmptyString(obj.state);
  const pincode = pickNonEmptyString(obj.pincode, obj.postalCode, obj.zip);
  const country = pickNonEmptyString(obj.country) || "India";

  if (!full_name) return { error: "Full name is required." };
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "A valid email address is required." };
  }
  const normalizedPhone = normalizeIndianPhone(phone);
  if (!normalizedPhone.valid) {
    return { error: "A valid 10-digit Indian mobile number is required." };
  }
  if (!line1) return { error: "Street address (Line 1) is required." };
  if (!city) return { error: "City is required." };
  if (!state) return { error: "State is required for GST calculation." };
  if (!/^\d{6}$/.test(pincode)) {
    return { error: "A valid 6-digit Indian PIN code is required." };
  }

  return {
    address: {
      full_name,
      email,
      phone: normalizedPhone.e164,
      line1,
      ...(line2 ? { line2 } : {}),
      city,
      state,
      pincode,
      country,
    },
  };
}

function generateOrderNumber(): string {
  const year = new Date().getFullYear();
  const timePart = Date.now().toString().slice(-4);
  const randPart = randomBytes(1).toString("hex").toUpperCase();
  return `JIV-${year}-${timePart}${randPart}`;
}

export async function POST(request: NextRequest) {
  let body: {
    items?: unknown;
    shippingAddress?: unknown;
    couponCode?: unknown;
  };
  try {
    body = (await request.json()) as {
      items?: unknown;
      shippingAddress?: unknown;
      couponCode?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return NextResponse.json(
      { error: "Your shopping bag is empty." },
      { status: 400 }
    );
  }

  const normalizedItems: CheckoutLineInput[] = [];
  for (const rawItem of body.items) {
    if (!rawItem || typeof rawItem !== "object") {
      return NextResponse.json(
        { error: "Invalid line item in bag." },
        { status: 400 }
      );
    }
    const item = rawItem as Record<string, unknown>;
    const productId = pickNonEmptyString(item.productId, item.product_id);
    const variantId = pickNonEmptyString(item.variantId, item.variant_id);
    const quantity = Math.floor(Number(item.quantity));
    if (!productId || !variantId || !Number.isFinite(quantity) || quantity < 1) {
      return NextResponse.json(
        { error: "Each item must have valid productId, variantId, and quantity." },
        { status: 400 }
      );
    }
    normalizedItems.push({
      productId,
      variantId,
      quantity,
      fallPicoAdded: Boolean(item.fallPicoAdded ?? item.fall_pico_added),
      blouseStitchingAdded: Boolean(
        item.blouseStitchingAdded ?? item.blouse_stitching_added
      ),
    });
  }

  const { address, error: addressError } = parseShippingAddress(
    body.shippingAddress
  );
  if (addressError || !address) {
    return NextResponse.json(
      { error: addressError ?? "Invalid shipping address." },
      { status: 400 }
    );
  }

  const customerPhoneLast10 = extractPhoneLast10(address.phone);
  if (customerPhoneLast10) {
    const blockedNumbers = await getBlockedNumbers();
    const isBlocked = blockedNumbers.some(
      (b) => extractPhoneLast10(b.phone) === customerPhoneLast10
    );
    if (isBlocked) {
      return NextResponse.json(
        {
          error:
            "Orders cannot be placed with this phone number. Please contact JIV FASHION concierge for assistance.",
        },
        { status: 403 }
      );
    }
  }

  const couponCode =
    typeof body.couponCode === "string" && body.couponCode.trim().length > 0
      ? body.couponCode.trim().toUpperCase()
      : null;

  let breakdown;
  try {
    breakdown = await calculateOrderTotals(
      normalizedItems,
      address.state,
      couponCode
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to compute order totals.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const orderNumber = generateOrderNumber();

  let rzpOrder;
  try {
    rzpOrder = await createRazorpayOrder(breakdown.amountPaise, orderNumber, {
      order_number: orderNumber,
      customer_email: address.email,
      shipping_state: address.state,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Unable to initiate Razorpay payment order.";
    return NextResponse.json({ error: message }, { status: 502 });
  }

  const nowIso = new Date().toISOString();
  const customerSession = await getCustomerSessionFromCookies().catch(
    () => null
  );
  const sessionUserId = isValidUuid(customerSession?.userId)
    ? customerSession.userId.trim()
    : null;
  let orderId: string;

  if (isSupabaseConfigured()) {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      return NextResponse.json(
        { error: "Supabase admin client not configured." },
        { status: 500 }
      );
    }

    let supabaseUserId: string | null = null;
    try {
      const supabase = await createSupabaseServerClient();
      if (supabase) {
        const { data } = await supabase.auth.getUser();
        supabaseUserId = data.user?.id ?? null;
      }
    } catch {
      supabaseUserId = null;
    }

    const userId = isValidUuid(supabaseUserId)
      ? supabaseUserId.trim()
      : sessionUserId;

    const { data: insertedOrder, error: orderError } = await admin
      .from("orders")
      .insert({
        order_number: orderNumber,
        user_id: userId,
        customer_name: address.full_name,
        customer_email: address.email,
        customer_phone: address.phone,
        shipping_address: address,
        subtotal_inr: breakdown.subtotalInr,
        customization_total_inr: breakdown.customizationTotalInr,
        discount_inr: breakdown.discountInr,
        coupon_code: breakdown.appliedCouponCode,
        shipping_fee_inr: breakdown.shippingFeeInr,
        taxable_value_inr: breakdown.taxableValueInr,
        cgst_inr: breakdown.cgstInr,
        sgst_inr: breakdown.sgstInr,
        igst_inr: breakdown.igstInr,
        total_inr: breakdown.totalInr,
        razorpay_order_id: rzpOrder.id,
        razorpay_payment_id: null,
        payment_status: "pending",
        order_status: "pending",
      })
      .select("id")
      .single();

    if (orderError || !insertedOrder) {
      return NextResponse.json(
        { error: orderError?.message ?? "Failed to create order record." },
        { status: 500 }
      );
    }

    orderId = insertedOrder.id as string;

    const itemRows = breakdown.items.map((line) => ({
      order_id: orderId,
      product_id: line.productId,
      variant_id: line.variantId,
      title: line.title,
      color_name: line.colorName,
      sku: line.sku,
      quantity: line.quantity,
      unit_price_inr: line.unitPriceInr,
      unit_cogs_inr: line.unitCogsInr,
      fall_pico_added: line.fallPicoAdded,
      blouse_stitching_added: line.blouseStitchingAdded,
      customization_fee_inr: line.customizationFeeInr,
      gst_rate_percent: line.gstRatePercent,
      line_total_inr: line.lineTotalInr,
      image_url: line.imageUrl,
    }));

    const { error: itemsError } = await admin
      .from("order_items")
      .insert(itemRows);

    if (itemsError) {
      await admin.from("orders").delete().eq("id", orderId);
      return NextResponse.json(
        { error: itemsError.message || "Failed to persist order items." },
        { status: 500 }
      );
    }
  } else {
    orderId = randomUUID();
    const demoItems: OrderItem[] = breakdown.items.map((line) => ({
      id: randomUUID(),
      order_id: orderId,
      product_id: line.productId,
      variant_id: line.variantId,
      title: line.title,
      color_name: line.colorName,
      sku: line.sku,
      quantity: line.quantity,
      unit_price_inr: line.unitPriceInr,
      unit_cogs_inr: line.unitCogsInr,
      fall_pico_added: line.fallPicoAdded,
      blouse_stitching_added: line.blouseStitchingAdded,
      customization_fee_inr: line.customizationFeeInr,
      gst_rate_percent: line.gstRatePercent,
      line_total_inr: line.lineTotalInr,
      image_url: line.imageUrl,
    }));

    const newOrder: Order = {
      id: orderId,
      order_number: orderNumber,
      user_id: sessionUserId,
      customer_name: address.full_name,
      customer_email: address.email,
      customer_phone: address.phone,
      shipping_address: address,
      subtotal_inr: breakdown.subtotalInr,
      customization_total_inr: breakdown.customizationTotalInr,
      discount_inr: breakdown.discountInr,
      coupon_code: breakdown.appliedCouponCode,
      shipping_fee_inr: breakdown.shippingFeeInr,
      taxable_value_inr: breakdown.taxableValueInr,
      cgst_inr: breakdown.cgstInr,
      sgst_inr: breakdown.sgstInr,
      igst_inr: breakdown.igstInr,
      total_inr: breakdown.totalInr,
      razorpay_order_id: rzpOrder.id,
      razorpay_payment_id: null,
      payment_status: "pending",
      order_status: "pending",
      items: demoItems,
      shipment: null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    getDemoStoreMutable().orders.unshift(newOrder);
  }

  // Strip private unitCogsInr from public checkout response breakdown
  const publicBreakdown = {
    ...breakdown,
    items: breakdown.items.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      title: line.title,
      colorName: line.colorName,
      sku: line.sku,
      quantity: line.quantity,
      unitPriceInr: line.unitPriceInr,
      fallPicoAdded: line.fallPicoAdded,
      blouseStitchingAdded: line.blouseStitchingAdded,
      customizationFeeInr: line.customizationFeeInr,
      gstRatePercent: line.gstRatePercent,
      lineTotalInr: line.lineTotalInr,
      imageUrl: line.imageUrl,
      stockQty: line.stockQty,
    })),
  };

  return NextResponse.json({
    orderId,
    orderNumber,
    razorpayOrderId: rzpOrder.id,
    amountPaise: breakdown.amountPaise,
    currency: "INR" as const,
    keyId: getRazorpayPublicKey(),
    demoMode: !isRazorpayConfigured(),
    breakdown: publicBreakdown,
  });
}
