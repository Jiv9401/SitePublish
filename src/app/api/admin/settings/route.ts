import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { recordAdminActivity, updateSiteSettings } from "@/lib/data/store";
import { requireStaffSession } from "@/lib/supabase/auth";
import type { SeasonalThemeId } from "@/themes/types";
import type {
  ExchangeReturnPolicy,
  SiteSettings,
  StoreConfig,
} from "@/types/database";

const VALID_THEME_IDS: ReadonlySet<SeasonalThemeId> = new Set([
  "default",
  "diwali",
  "wedding",
  "navratri",
  "festive-sale",
]);

export async function PATCH(request: NextRequest) {
  try {
    const session = await requireStaffSession();

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const patch: Partial<SiteSettings> = {};

    if (body.active_theme_id !== undefined) {
      if (
        typeof body.active_theme_id !== "string" ||
        !VALID_THEME_IDS.has(body.active_theme_id as SeasonalThemeId)
      ) {
        return NextResponse.json(
          { error: "Invalid active_theme_id." },
          { status: 400 }
        );
      }
      patch.active_theme_id = body.active_theme_id as SeasonalThemeId;
    }

    if (body.announcement_text !== undefined) {
      patch.announcement_text =
        typeof body.announcement_text === "string"
          ? body.announcement_text.trim() || null
          : null;
    }

    if (typeof body.hero_headline === "string") {
      patch.hero_headline = body.hero_headline.trim();
    }
    if (typeof body.hero_subheadline === "string") {
      patch.hero_subheadline = body.hero_subheadline.trim();
    }
    if (typeof body.hero_media_url === "string") {
      patch.hero_media_url = body.hero_media_url.trim();
    }

    if (body.free_shipping_threshold_inr !== undefined) {
      const val = Number(body.free_shipping_threshold_inr);
      if (!Number.isFinite(val) || val < 0) {
        return NextResponse.json(
          { error: "free_shipping_threshold_inr must be a non-negative number." },
          { status: 400 }
        );
      }
      patch.free_shipping_threshold_inr = Math.round(val);
    }

    if (body.fall_pico_fee_inr !== undefined) {
      const val = Number(body.fall_pico_fee_inr);
      if (!Number.isFinite(val) || val < 0) {
        return NextResponse.json(
          { error: "fall_pico_fee_inr must be a non-negative number." },
          { status: 400 }
        );
      }
      patch.fall_pico_fee_inr = Math.round(val);
    }

    if (body.blouse_stitching_fee_inr !== undefined) {
      const val = Number(body.blouse_stitching_fee_inr);
      if (!Number.isFinite(val) || val < 0) {
        return NextResponse.json(
          { error: "blouse_stitching_fee_inr must be a non-negative number." },
          { status: 400 }
        );
      }
      patch.blouse_stitching_fee_inr = Math.round(val);
    }

    if (
      body.exchange_policy !== undefined &&
      typeof body.exchange_policy === "object" &&
      body.exchange_policy !== null
    ) {
      patch.exchange_policy = body.exchange_policy as ExchangeReturnPolicy;
    }

    if (body.store_config !== undefined) {
      if (
        typeof body.store_config !== "object" ||
        body.store_config === null ||
        Array.isArray(body.store_config)
      ) {
        return NextResponse.json(
          { error: "store_config must be a valid object." },
          { status: 400 }
        );
      }
      patch.store_config = body.store_config as StoreConfig;
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json(
        { error: "No valid settings fields provided." },
        { status: 400 }
      );
    }

    const settings = await updateSiteSettings(patch);

    const updatedKeys = Object.keys(patch);
    const storeConfigKeys =
      patch.store_config && typeof patch.store_config === "object"
        ? Object.keys(patch.store_config)
        : [];
    const detailSummary = [
      ...updatedKeys.filter((k) => k !== "store_config"),
      ...storeConfigKeys.map((k) => `store_config.${k}`),
    ].join(", ");

    await recordAdminActivity({
      actor_email: session.email ?? "admin@jivfashion.in",
      action: "updated_settings",
      section: "Store & Theme Settings",
      detail: `Updated settings (${detailSummary || "configuration"}).`,
    });

    revalidateTag("site-settings", "max");
    revalidatePath("/");
    revalidatePath("/exchange-and-returns");
    revalidatePath("/collections");
    revalidatePath("/sarees/[slug]", "page");

    return NextResponse.json({ settings });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to update site settings.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
