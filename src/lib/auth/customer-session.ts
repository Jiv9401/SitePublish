import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { ShippingAddress } from "@/types/database";

export const CUSTOMER_SESSION_COOKIE_NAME = "jiv_customer_session";
export const CUSTOMER_OTP_CHALLENGE_COOKIE_NAME = "jiv_customer_otp_challenge";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const OTP_CHALLENGE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface NormalizedIndianPhone {
  valid: boolean;
  e164: string;
  last10: string;
}

export interface CustomerSessionPayload {
  phoneE164: string;
  last10: string;
  fullName: string | null;
  email: string | null;
  savedAddress?: ShippingAddress | null;
  userId?: string | null;
  exp: number;
}

export type CustomerSessionInput = Omit<CustomerSessionPayload, "exp"> & {
  exp?: number;
};

interface OtpChallengePayload {
  phoneE164: string;
  last10: string;
  otpHash: string;
  exp: number;
}

function getCustomerSessionSecret(): string {
  return (
    process.env.CUSTOMER_SESSION_SECRET?.trim() ||
    process.env.RAZORPAY_KEY_SECRET?.trim() ||
    "jiv-fashion-dev-customer-secret"
  );
}

function signBase64Url(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(encodedPayload, "utf8")
    .digest("base64url");
}

function timingSafeStringEquals(expected: string, provided: string): boolean {
  if (!expected || !provided || expected.length !== provided.length) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

function normalizeExpiryMs(exp?: number): number {
  if (typeof exp === "number" && Number.isFinite(exp)) {
    return exp < 1e12 ? exp * 1000 : exp;
  }
  return Date.now() + SESSION_TTL_MS;
}

export function normalizeIndianPhone(input: string): NormalizedIndianPhone {
  if (typeof input !== "string") {
    return { valid: false, e164: "", last10: "" };
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return { valid: false, e164: "", last10: "" };
  }

  const digits = trimmed.replace(/\D/g, "");
  let tenDigits = "";

  if (digits.length === 10) {
    tenDigits = digits;
  } else if (digits.length === 11 && digits.startsWith("0")) {
    tenDigits = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith("91")) {
    tenDigits = digits.slice(2);
  } else if (digits.length === 13 && digits.startsWith("091")) {
    tenDigits = digits.slice(3);
  } else if (digits.length === 14 && digits.startsWith("0091")) {
    tenDigits = digits.slice(4);
  }

  if (!/^[6-9]\d{9}$/.test(tenDigits)) {
    return { valid: false, e164: "", last10: "" };
  }

  return {
    valid: true,
    e164: `+91${tenDigits}`,
    last10: tenDigits,
  };
}

export function extractPhoneLast10(input: string | null | undefined): string {
  if (!input || typeof input !== "string") return "";
  const normalized = normalizeIndianPhone(input);
  if (normalized.valid) return normalized.last10;
  const digits = input.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

export function createCustomerSessionToken(
  payload: CustomerSessionInput
): string {
  const fullPayload: CustomerSessionPayload = {
    phoneE164: payload.phoneE164,
    last10: payload.last10,
    fullName: payload.fullName ?? null,
    email: payload.email ?? null,
    savedAddress: payload.savedAddress ?? null,
    userId: payload.userId ?? null,
    exp: normalizeExpiryMs(payload.exp),
  };

  const encodedPayload = Buffer.from(
    JSON.stringify(fullPayload),
    "utf8"
  ).toString("base64url");
  const signature = signBase64Url(encodedPayload, getCustomerSessionSecret());
  return `${encodedPayload}.${signature}`;
}

export function verifyCustomerSessionToken(
  token: string | null | undefined
): CustomerSessionPayload | null {
  if (!token || typeof token !== "string") {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return null;
  }

  const expectedSignature = signBase64Url(
    encodedPayload,
    getCustomerSessionSecret()
  );
  if (!timingSafeStringEquals(expectedSignature, providedSignature)) {
    return null;
  }

  try {
    const rawJson = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed = JSON.parse(rawJson) as Partial<CustomerSessionPayload>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.phoneE164 !== "string" ||
      typeof parsed.last10 !== "string" ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }

    const expMs = normalizeExpiryMs(parsed.exp);
    if (expMs <= Date.now()) {
      return null;
    }

    return {
      phoneE164: parsed.phoneE164,
      last10: parsed.last10,
      fullName: typeof parsed.fullName === "string" ? parsed.fullName : null,
      email: typeof parsed.email === "string" ? parsed.email : null,
      savedAddress:
        parsed.savedAddress && typeof parsed.savedAddress === "object"
          ? (parsed.savedAddress as ShippingAddress)
          : null,
      userId: typeof parsed.userId === "string" ? parsed.userId : null,
      exp: expMs,
    };
  } catch {
    return null;
  }
}

export async function getCustomerSessionFromCookies(): Promise<CustomerSessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(CUSTOMER_SESSION_COOKIE_NAME)?.value;
  return verifyCustomerSessionToken(token);
}

export async function setCustomerSessionCookie(
  payload: CustomerSessionInput
): Promise<CustomerSessionPayload> {
  const exp = normalizeExpiryMs(payload.exp);
  const fullPayload: CustomerSessionPayload = {
    phoneE164: payload.phoneE164,
    last10: payload.last10,
    fullName: payload.fullName ?? null,
    email: payload.email ?? null,
    savedAddress: payload.savedAddress ?? null,
    userId: payload.userId ?? null,
    exp,
  };

  const token = createCustomerSessionToken(fullPayload);
  const cookieStore = await cookies();
  const maxAge = Math.max(1, Math.floor((exp - Date.now()) / 1000));

  cookieStore.set(CUSTOMER_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  });

  return fullPayload;
}

export async function clearCustomerSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(CUSTOMER_SESSION_COOKIE_NAME);
}

function hashOtp(last10: string, otp: string): string {
  return createHmac("sha256", getCustomerSessionSecret())
    .update(`otp:${last10}:${otp}`, "utf8")
    .digest("hex");
}

export async function setOtpChallengeCookie(
  phoneE164: string,
  last10: string,
  otp: string
): Promise<void> {
  const challenge: OtpChallengePayload = {
    phoneE164,
    last10,
    otpHash: hashOtp(last10, otp),
    exp: Date.now() + OTP_CHALLENGE_TTL_MS,
  };

  const encoded = Buffer.from(JSON.stringify(challenge), "utf8").toString(
    "base64url"
  );
  const sig = signBase64Url(encoded, getCustomerSessionSecret());
  const cookieStore = await cookies();

  cookieStore.set(CUSTOMER_OTP_CHALLENGE_COOKIE_NAME, `${encoded}.${sig}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(OTP_CHALLENGE_TTL_MS / 1000),
  });
}

export async function verifyOtpChallengeCookie(
  last10: string,
  otp: string
): Promise<boolean> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(CUSTOMER_OTP_CHALLENGE_COOKIE_NAME)?.value;
  if (!raw) return false;

  const parts = raw.split(".");
  if (parts.length !== 2) return false;

  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return false;

  const expectedSig = signBase64Url(encoded, getCustomerSessionSecret());
  if (!timingSafeStringEquals(expectedSig, providedSig)) return false;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as Partial<OtpChallengePayload>;

    if (
      !parsed ||
      parsed.last10 !== last10 ||
      typeof parsed.otpHash !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= Date.now()
    ) {
      return false;
    }

    const candidateHash = hashOtp(last10, otp);
    return timingSafeStringEquals(parsed.otpHash, candidateHash);
  } catch {
    return false;
  }
}

export async function clearOtpChallengeCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(CUSTOMER_OTP_CHALLENGE_COOKIE_NAME);
}
