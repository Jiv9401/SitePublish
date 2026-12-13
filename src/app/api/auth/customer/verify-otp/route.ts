import { NextRequest, NextResponse } from "next/server";
import {
  clearOtpChallengeCookie,
  extractPhoneLast10,
  normalizeIndianPhone,
  setCustomerSessionCookie,
  verifyOtpChallengeCookie,
} from "@/lib/auth/customer-session";
import { getOrders } from "@/lib/data/store";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ShippingAddress } from "@/types/database";

const DEMO_OTP_CODE = "123456";

function pickTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function POST(request: NextRequest) {
  let body: {
    phone?: unknown;
    otp?: unknown;
    fullName?: unknown;
    email?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { verified: false, error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const rawPhone = typeof body.phone === "string" ? body.phone : "";
  const normalized = normalizeIndianPhone(rawPhone);

  if (!normalized.valid) {
    return NextResponse.json(
      {
        verified: false,
        error: "Please enter a valid 10-digit Indian mobile number.",
      },
      { status: 400 }
    );
  }

  const otp = typeof body.otp === "string" ? body.otp.trim() : "";
  if (!otp) {
    return NextResponse.json(
      { verified: false, error: "Please enter the 6-digit OTP." },
      { status: 400 }
    );
  }

  const useSupabasePhoneOtp =
    isSupabaseConfigured() && process.env.ENABLE_SUPABASE_PHONE_OTP === "true";

  let userId: string | null = null;
  let supabaseEmail: string | null = null;
  let supabaseFullName: string | null = null;

  if (useSupabasePhoneOtp) {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return NextResponse.json(
        { verified: false, error: "Supabase client is not configured." },
        { status: 500 }
      );
    }

    const { data, error } = await supabase.auth.verifyOtp({
      phone: normalized.e164,
      token: otp,
      type: "sms",
    });

    if (error || !data.user) {
      return NextResponse.json(
        {
          verified: false,
          error: error?.message || "Invalid or expired OTP.",
        },
        { status: 401 }
      );
    }

    userId = data.user.id;
    supabaseEmail = pickTrimmedString(data.user.email)?.toLowerCase() ?? null;
    supabaseFullName = pickTrimmedString(data.user.user_metadata?.full_name);
  } else {
    const challengeMatched = await verifyOtpChallengeCookie(
      normalized.last10,
      otp
    );
    if (!challengeMatched && otp !== DEMO_OTP_CODE) {
      return NextResponse.json(
        {
          verified: false,
          error: "Invalid OTP. In Demo Mode, please enter 123456.",
        },
        { status: 401 }
      );
    }
    await clearOtpChallengeCookie();
  }

  const providedFullName = pickTrimmedString(body.fullName);
  const rawEmail = pickTrimmedString(body.email)?.toLowerCase() ?? null;
  if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    return NextResponse.json(
      { verified: false, error: "Please enter a valid email address." },
      { status: 400 }
    );
  }

  // Auto-hydrate customer details & saved shipping address from existing orders
  let hydratedFullName: string | null = null;
  let hydratedEmail: string | null = null;
  let hydratedAddress: ShippingAddress | null = null;

  try {
    const allOrders = await getOrders();
    const matchedOrder = allOrders.find((order) => {
      if (userId && order.user_id && order.user_id === userId) {
        return true;
      }
      const orderPhoneLast10 = extractPhoneLast10(order.customer_phone);
      const shippingPhoneLast10 = extractPhoneLast10(
        order.shipping_address?.phone
      );
      return (
        orderPhoneLast10 === normalized.last10 ||
        shippingPhoneLast10 === normalized.last10
      );
    });

    if (matchedOrder) {
      hydratedFullName =
        pickTrimmedString(matchedOrder.customer_name) ??
        pickTrimmedString(matchedOrder.shipping_address?.full_name);
      hydratedEmail =
        pickTrimmedString(matchedOrder.customer_email)?.toLowerCase() ??
        pickTrimmedString(matchedOrder.shipping_address?.email)?.toLowerCase() ??
        null;
      if (
        matchedOrder.shipping_address &&
        typeof matchedOrder.shipping_address === "object"
      ) {
        hydratedAddress = matchedOrder.shipping_address;
      }
    }
  } catch {
    // Non-fatal: proceed without order auto-hydration
  }

  const resolvedFullName =
    providedFullName ?? hydratedFullName ?? supabaseFullName ?? null;
  const resolvedEmail = rawEmail ?? hydratedEmail ?? supabaseEmail ?? null;

  const session = await setCustomerSessionCookie({
    phoneE164: normalized.e164,
    last10: normalized.last10,
    fullName: resolvedFullName,
    email: resolvedEmail,
    savedAddress: hydratedAddress,
    userId,
  });

  return NextResponse.json({
    verified: true,
    demoMode: !useSupabasePhoneOtp,
    customer: {
      phoneE164: session.phoneE164,
      last10: session.last10,
      fullName: session.fullName,
      email: session.email,
      savedAddress: session.savedAddress ?? null,
      userId: session.userId ?? null,
    },
  });
}
