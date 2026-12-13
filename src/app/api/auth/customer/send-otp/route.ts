import { NextRequest, NextResponse } from "next/server";
import {
  normalizeIndianPhone,
  setOtpChallengeCookie,
} from "@/lib/auth/customer-session";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const DEMO_OTP_CODE = "123456";

export async function POST(request: NextRequest) {
  let body: { phone?: unknown };
  try {
    body = (await request.json()) as { phone?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const rawPhone = typeof body.phone === "string" ? body.phone : "";
  const normalized = normalizeIndianPhone(rawPhone);

  if (!normalized.valid) {
    return NextResponse.json(
      { error: "Please enter a valid 10-digit Indian mobile number." },
      { status: 400 }
    );
  }

  const useSupabasePhoneOtp =
    isSupabaseConfigured() && process.env.ENABLE_SUPABASE_PHONE_OTP === "true";

  if (useSupabasePhoneOtp) {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return NextResponse.json(
        { error: "Supabase client is not configured." },
        { status: 500 }
      );
    }

    const { error } = await supabase.auth.signInWithOtp({
      phone: normalized.e164,
    });

    if (error) {
      return NextResponse.json(
        { error: error.message || "Unable to send OTP via SMS." },
        { status: 400 }
      );
    }

    return NextResponse.json({
      sent: true,
      phoneE164: normalized.e164,
      last10: normalized.last10,
      demoMode: false,
    });
  }

  await setOtpChallengeCookie(
    normalized.e164,
    normalized.last10,
    DEMO_OTP_CODE
  );

  return NextResponse.json({
    sent: true,
    phoneE164: normalized.e164,
    last10: normalized.last10,
    demoMode: true,
    demoOtpHint: DEMO_OTP_CODE,
  });
}
