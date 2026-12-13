import { NextRequest, NextResponse } from "next/server";
import {
  clearCustomerSessionCookie,
  clearOtpChallengeCookie,
  extractPhoneLast10,
  getCustomerSessionFromCookies,
  normalizeIndianPhone,
  setCustomerSessionCookie,
} from "@/lib/auth/customer-session";
import { getOrders } from "@/lib/data/store";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type {
  Order,
  OrderItem,
  OrderStatus,
  Shipment,
  ShippingAddress,
} from "@/types/database";

const CURRENT_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "pending",
  "paid",
  "confirmed",
  "packed",
  "shipped",
]);

const PREVIOUS_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "delivered",
  "cancelled",
  "refunded",
]);

function resolveShipmentRecord(
  raw: Shipment | Shipment[] | null | undefined
): Shipment | null {
  if (!raw) return null;
  return Array.isArray(raw) ? raw[0] ?? null : raw;
}

function sanitizeOrderForCustomer(order: Order) {
  const sanitizedItems = (order.items ?? []).map((item) => {
    const publicItem = { ...item } as Omit<OrderItem, "unit_cogs_inr"> & {
      unit_cogs_inr?: number;
    };
    delete publicItem.unit_cogs_inr;
    return publicItem as Omit<OrderItem, "unit_cogs_inr">;
  });

  return {
    ...order,
    shipment: resolveShipmentRecord(
      order.shipment as Shipment | Shipment[] | null | undefined
    ),
    items: sanitizedItems,
  };
}

function pickString(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return "";
}

export async function GET() {
  const session = await getCustomerSessionFromCookies();

  if (!session) {
    return NextResponse.json({
      authenticated: false,
      customer: null,
      currentOrders: [],
      previousOrders: [],
    });
  }

  const allOrders = await getOrders();
  const matchingOrders = allOrders.filter((order) => {
    if (session.userId && order.user_id && order.user_id === session.userId) {
      return true;
    }
    const orderPhoneLast10 = extractPhoneLast10(order.customer_phone);
    const shippingPhoneLast10 = extractPhoneLast10(
      order.shipping_address?.phone
    );
    return (
      orderPhoneLast10 === session.last10 ||
      shippingPhoneLast10 === session.last10
    );
  });

  const currentOrders = matchingOrders
    .filter((order) => CURRENT_ORDER_STATUSES.has(order.order_status))
    .map(sanitizeOrderForCustomer);

  const previousOrders = matchingOrders
    .filter((order) => PREVIOUS_ORDER_STATUSES.has(order.order_status))
    .map(sanitizeOrderForCustomer);

  const latestMatchedOrder = matchingOrders[0];

  return NextResponse.json({
    authenticated: true,
    customer: {
      phoneE164: session.phoneE164,
      last10: session.last10,
      fullName: session.fullName ?? latestMatchedOrder?.customer_name ?? null,
      email: session.email ?? latestMatchedOrder?.customer_email ?? null,
      savedAddress:
        session.savedAddress ?? latestMatchedOrder?.shipping_address ?? null,
      userId: session.userId ?? null,
    },
    currentOrders,
    previousOrders,
  });
}

export async function PATCH(request: NextRequest) {
  const session = await getCustomerSessionFromCookies();
  if (!session) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  let body: {
    fullName?: unknown;
    email?: unknown;
    savedAddress?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  let nextFullName = session.fullName;
  if (body.fullName !== undefined) {
    if (body.fullName === null) {
      nextFullName = null;
    } else if (typeof body.fullName === "string") {
      nextFullName = body.fullName.trim() || null;
    } else {
      return NextResponse.json(
        { error: "Invalid fullName value." },
        { status: 400 }
      );
    }
  }

  let nextEmail = session.email;
  if (body.email !== undefined) {
    if (body.email === null || body.email === "") {
      nextEmail = null;
    } else if (typeof body.email === "string") {
      const normalizedEmail = body.email.trim().toLowerCase();
      if (
        normalizedEmail &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
      ) {
        return NextResponse.json(
          { error: "Please enter a valid email address." },
          { status: 400 }
        );
      }
      nextEmail = normalizedEmail || null;
    } else {
      return NextResponse.json(
        { error: "Invalid email value." },
        { status: 400 }
      );
    }
  }

  let nextSavedAddress = session.savedAddress ?? null;
  if (body.savedAddress !== undefined) {
    if (body.savedAddress === null) {
      nextSavedAddress = null;
    } else if (typeof body.savedAddress === "object") {
      const rawAddr = body.savedAddress as Record<string, unknown>;
      const rawPhone = pickString(rawAddr.phone, session.phoneE164);
      const normalizedPhone = normalizeIndianPhone(rawPhone);
      const pincode = pickString(rawAddr.pincode, rawAddr.postalCode, rawAddr.zip);

      if (pincode && !/^\d{6}$/.test(pincode)) {
        return NextResponse.json(
          { error: "Please enter a valid 6-digit Indian PIN code." },
          { status: 400 }
        );
      }

      const addrEmail = pickString(rawAddr.email, nextEmail).toLowerCase();
      if (addrEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addrEmail)) {
        return NextResponse.json(
          { error: "Please enter a valid address email." },
          { status: 400 }
        );
      }

      const line2 = pickString(rawAddr.line2, rawAddr.addressLine2);

      const sanitizedAddress: ShippingAddress = {
        full_name: pickString(
          rawAddr.full_name,
          rawAddr.fullName,
          rawAddr.name,
          nextFullName
        ),
        email: addrEmail,
        phone: normalizedPhone.valid ? normalizedPhone.e164 : session.phoneE164,
        line1: pickString(rawAddr.line1, rawAddr.addressLine1),
        ...(line2 ? { line2 } : {}),
        city: pickString(rawAddr.city),
        state: pickString(rawAddr.state),
        pincode,
        country: pickString(rawAddr.country) || "India",
      };

      nextSavedAddress = sanitizedAddress;
      if (!nextFullName && sanitizedAddress.full_name) {
        nextFullName = sanitizedAddress.full_name;
      }
      if (!nextEmail && sanitizedAddress.email) {
        nextEmail = sanitizedAddress.email;
      }
    } else {
      return NextResponse.json(
        { error: "Invalid savedAddress value." },
        { status: 400 }
      );
    }
  }

  const updated = await setCustomerSessionCookie({
    phoneE164: session.phoneE164,
    last10: session.last10,
    fullName: nextFullName,
    email: nextEmail,
    savedAddress: nextSavedAddress,
    userId: session.userId ?? null,
  });

  return NextResponse.json({
    updated: true,
    customer: {
      phoneE164: updated.phoneE164,
      last10: updated.last10,
      fullName: updated.fullName,
      email: updated.email,
      savedAddress: updated.savedAddress ?? null,
      userId: updated.userId ?? null,
    },
  });
}

export async function DELETE() {
  await clearCustomerSessionCookie();
  await clearOtpChallengeCookie();

  if (isSupabaseConfigured()) {
    try {
      const supabase = await createSupabaseServerClient();
      if (supabase) {
        await supabase.auth.signOut();
      }
    } catch {
      // Non-fatal on logout
    }
  }

  return NextResponse.json({
    signedOut: true,
    authenticated: false,
  });
}
