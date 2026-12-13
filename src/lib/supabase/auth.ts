import { createSupabaseServerClient } from "./server";
import { isSupabaseConfigured } from "./config";
import type { Profile, UserRole } from "@/types/database";

export interface AuthSessionContext {
  mode: "supabase" | "demo";
  userId: string | null;
  email: string | null;
  role: UserRole;
  profile: Profile | null;
}

const STAFF_ROLES: ReadonlySet<UserRole> = new Set([
  "admin",
  "accountant",
  "merchandiser",
]);

export function isStaffRole(role: UserRole): boolean {
  return STAFF_ROLES.has(role);
}

export async function getCurrentUserContext(): Promise<AuthSessionContext> {
  if (!isSupabaseConfigured()) {
    return {
      mode: "demo",
      userId: "demo-admin",
      email: "admin@jivfashion.in",
      role: "admin",
      profile: {
        id: "demo-admin",
        email: "admin@jivfashion.in",
        full_name: "JIV Atelier Director (Demo Mode)",
        phone: "+91 98200 11223",
        role: "admin",
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
    };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      mode: "supabase",
      userId: null,
      email: null,
      role: "customer",
      profile: null,
    };
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      mode: "supabase",
      userId: null,
      email: null,
      role: "customer",
      profile: null,
    };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  const adminEmails = (process.env.JIV_ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const resolvedRole: UserRole =
    (profile?.role as UserRole | undefined) ??
    (user.email && adminEmails.includes(user.email.toLowerCase())
      ? "admin"
      : "customer");

  return {
    mode: "supabase",
    userId: user.id,
    email: user.email ?? null,
    role: resolvedRole,
    profile: (profile as Profile | null) ?? null,
  };
}

export async function requireStaffSession(): Promise<AuthSessionContext> {
  const ctx = await getCurrentUserContext();
  if (ctx.mode === "supabase" && (!ctx.userId || !isStaffRole(ctx.role))) {
    throw new Error("UNAUTHORIZED_STAFF_ACCESS");
  }
  return ctx;
}
