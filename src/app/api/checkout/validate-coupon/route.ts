import { NextRequest, NextResponse } from "next/server";
import { getCoupons } from "@/lib/data/store";
import { evaluateCouponAgainstBase } from "@/lib/payments/pricing";

export async function POST(request: NextRequest) {
  let body: { code?: unknown; subtotalInr?: unknown };
  try {
    body = (await request.json()) as { code?: unknown; subtotalInr?: unknown };
  } catch {
    return NextResponse.json(
      { valid: false, error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  const subtotalInr =
    typeof body.subtotalInr === "number" && Number.isFinite(body.subtotalInr)
      ? body.subtotalInr
      : NaN;

  if (!code) {
    return NextResponse.json(
      { valid: false, error: "Please enter a coupon code." },
      { status: 400 }
    );
  }

  if (Number.isNaN(subtotalInr) || subtotalInr < 0) {
    return NextResponse.json(
      { valid: false, error: "Invalid order subtotal." },
      { status: 400 }
    );
  }

  const coupons = await getCoupons();
  const result = evaluateCouponAgainstBase(coupons, code, subtotalInr);

  if (!result.valid || !result.code) {
    return NextResponse.json(
      { valid: false, error: result.error ?? "Invalid coupon code." },
      { status: 400 }
    );
  }

  return NextResponse.json({
    valid: true,
    code: result.code,
    description: result.description ?? "",
    discountInr: result.discountInr,
  });
}
