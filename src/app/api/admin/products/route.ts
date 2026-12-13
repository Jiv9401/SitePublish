import { randomUUID } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable, recordAdminActivity } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { FabricDetailStory, Product, ProductVariant } from "@/types/database";

interface VariantInput {
  sku?: unknown;
  color_name?: unknown;
  color_hex?: unknown;
  price_inr?: unknown;
  compare_at_price_inr?: unknown;
  cogs_inr?: unknown;
  stock_qty?: unknown;
  primary_image?: unknown;
  secondary_image?: unknown;
  detail_images?: unknown;
  preview_video_url?: unknown;
  is_default?: unknown;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function toFiniteNumber(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function normalizeVariantsInput(
  rawVariants: unknown,
  basePriceInr: number
): Omit<ProductVariant, "id" | "product_id">[] {
  const list = Array.isArray(rawVariants) ? (rawVariants as VariantInput[]) : [];
  const sourceList = list.length > 0 ? list : [{}];

  let hasDefault = false;
  const normalized = sourceList.map((v, index) => {
    const isDef = Boolean(v.is_default);
    if (isDef) hasDefault = true;

    const primaryImage =
      typeof v.primary_image === "string" && v.primary_image.trim()
        ? v.primary_image.trim()
        : "https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=1100&q=85";
    const secondaryImage =
      typeof v.secondary_image === "string" && v.secondary_image.trim()
        ? v.secondary_image.trim()
        : primaryImage;

    const skuRaw = typeof v.sku === "string" ? v.sku.trim().toUpperCase() : "";
    const sku =
      skuRaw ||
      `JIV-${Date.now().toString(36).toUpperCase().slice(-5)}-${index + 1}`;

    return {
      sku,
      color_name:
        typeof v.color_name === "string" && v.color_name.trim()
          ? v.color_name.trim()
          : "Signature Shade",
      color_hex:
        typeof v.color_hex === "string" && v.color_hex.trim()
          ? v.color_hex.trim()
          : "#461D28",
      price_inr: Math.max(
        0,
        Math.round(toFiniteNumber(v.price_inr, basePriceInr))
      ),
      compare_at_price_inr: toNullableNumber(v.compare_at_price_inr),
      cogs_inr: Math.max(0, Math.round(toFiniteNumber(v.cogs_inr, 0))),
      stock_qty: Math.max(0, Math.round(toFiniteNumber(v.stock_qty, 5))),
      primary_image: primaryImage,
      secondary_image: secondaryImage,
      detail_images: Array.isArray(v.detail_images)
        ? v.detail_images.filter(
            (img): img is string => typeof img === "string" && img.trim().length > 0
          )
        : [],
      preview_video_url:
        typeof v.preview_video_url === "string" && v.preview_video_url.trim()
          ? v.preview_video_url.trim()
          : null,
      is_default: isDef,
    };
  });

  if (!hasDefault && normalized.length > 0) {
    normalized[0].is_default = true;
  }

  return normalized;
}

function revalidateProductCaches(slug?: string) {
  revalidateTag("products", "max");
  if (slug) {
    revalidateTag(`product-${slug}`, "max");
  }
  revalidatePath("/");
  revalidatePath("/collections");
  revalidatePath("/collections/[slug]", "page");
  revalidatePath("/sarees/[slug]", "page");
}

export async function POST(request: NextRequest) {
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

    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) {
      return NextResponse.json(
        { error: "Product title is required." },
        { status: 400 }
      );
    }

    const basePriceInr = Math.max(
      0,
      Math.round(toFiniteNumber(body.base_price_inr, 0))
    );
    if (basePriceInr <= 0) {
      return NextResponse.json(
        { error: "base_price_inr must be greater than 0." },
        { status: 400 }
      );
    }

    const collectionId =
      typeof body.collection_id === "string" && body.collection_id.trim()
        ? body.collection_id.trim()
        : "";
    if (!collectionId) {
      return NextResponse.json(
        { error: "collection_id is required." },
        { status: 400 }
      );
    }

    const rawSlug =
      typeof body.slug === "string" && body.slug.trim()
        ? slugify(body.slug)
        : slugify(title);
    const baseSlug = rawSlug || `saree-${Date.now().toString(36)}`;

    const variantsPayload = normalizeVariantsInput(body.variants, basePriceInr);
    const fabricStories: FabricDetailStory[] = Array.isArray(body.fabric_stories)
      ? (body.fabric_stories as FabricDetailStory[])
      : [];

    const nowIso = new Date().toISOString();

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data: existingSlug } = await admin
        .from("products")
        .select("id")
        .eq("slug", baseSlug)
        .maybeSingle();

      const slug = existingSlug
        ? `${baseSlug}-${Date.now().toString(36).slice(-4)}`
        : baseSlug;

      const { data: insertedProduct, error: productError } = await admin
        .from("products")
        .insert({
          slug,
          title,
          subtitle:
            typeof body.subtitle === "string" ? body.subtitle.trim() : "",
          description:
            typeof body.description === "string" ? body.description.trim() : "",
          collection_id: collectionId,
          fabric:
            typeof body.fabric === "string" && body.fabric.trim()
              ? body.fabric.trim()
              : "Pure Handloom Silk",
          weave_origin:
            typeof body.weave_origin === "string" && body.weave_origin.trim()
              ? body.weave_origin.trim()
              : "Varanasi, India",
          zari_grade:
            typeof body.zari_grade === "string" && body.zari_grade.trim()
              ? body.zari_grade.trim()
              : "Tested Heritage Zari",
          length_meters: toFiniteNumber(body.length_meters, 5.5),
          blouse_included:
            body.blouse_included === undefined
              ? true
              : Boolean(body.blouse_included),
          blouse_length_meters: toFiniteNumber(body.blouse_length_meters, 0.9),
          care_instructions:
            typeof body.care_instructions === "string" &&
            body.care_instructions.trim()
              ? body.care_instructions.trim()
              : "Dry Clean Only. Store wrapped in breathable muslin.",
          hsn_code:
            typeof body.hsn_code === "string" && body.hsn_code.trim()
              ? body.hsn_code.trim()
              : "5007",
          gst_rate_percent: Math.max(
            0,
            toFiniteNumber(body.gst_rate_percent, 5)
          ),
          base_price_inr: basePriceInr,
          compare_at_price_inr: toNullableNumber(body.compare_at_price_inr),
          is_featured: Boolean(body.is_featured),
          is_bridal_couture: Boolean(body.is_bridal_couture),
          is_active:
            body.is_active === undefined ? true : Boolean(body.is_active),
          rating_avg: 5.0,
          review_count: 0,
          fabric_stories: fabricStories,
        })
        .select("id")
        .single();

      if (productError || !insertedProduct) {
        return NextResponse.json(
          { error: productError?.message ?? "Failed to create product." },
          { status: 500 }
        );
      }

      const { error: variantsError } = await admin
        .from("product_variants")
        .insert(
          variantsPayload.map((variant) => ({
            ...variant,
            product_id: insertedProduct.id,
          }))
        );

      if (variantsError) {
        await admin.from("products").delete().eq("id", insertedProduct.id);
        return NextResponse.json(
          { error: variantsError.message },
          { status: 500 }
        );
      }

      const { data: fullProduct, error: fetchError } = await admin
        .from("products")
        .select("*, variants:product_variants(*), collection:collections(slug, name)")
        .eq("id", insertedProduct.id)
        .single();

      if (fetchError || !fullProduct) {
        return NextResponse.json(
          { error: fetchError?.message ?? "Failed to load created product." },
          { status: 500 }
        );
      }

      const col = (fullProduct as Record<string, unknown>).collection as {
        slug?: string;
        name?: string;
      } | null;

      const product: Product = {
        ...(fullProduct as unknown as Product),
        collection_slug: col?.slug,
        collection_name: col?.name,
      };

      await recordAdminActivity({
        actor_email: session.email ?? "admin@jivfashion.in",
        action: "created_product",
        section: "Catalog & Inventory",
        detail: `Added saree "${product.title}" (${product.variants.length} variant${product.variants.length === 1 ? "" : "s"}).`,
      });

      revalidateProductCaches(product.slug);
      return NextResponse.json({ product }, { status: 201 });
    }

    // Demo Store mode
    const demoStore = getDemoStoreMutable();
    const slugTaken = demoStore.products.some((p) => p.slug === baseSlug);
    const slug = slugTaken
      ? `${baseSlug}-${Date.now().toString(36).slice(-4)}`
      : baseSlug;

    const productId = `prod-${randomUUID().slice(0, 8)}`;
    const matchedCol = demoStore.collections.find((c) => c.id === collectionId);

    const newProduct: Product = {
      id: productId,
      slug,
      title,
      subtitle: typeof body.subtitle === "string" ? body.subtitle.trim() : "",
      description:
        typeof body.description === "string" ? body.description.trim() : "",
      collection_id: collectionId,
      collection_slug: matchedCol?.slug,
      collection_name: matchedCol?.name,
      fabric:
        typeof body.fabric === "string" && body.fabric.trim()
          ? body.fabric.trim()
          : "Pure Handloom Silk",
      weave_origin:
        typeof body.weave_origin === "string" && body.weave_origin.trim()
          ? body.weave_origin.trim()
          : "Varanasi, India",
      zari_grade:
        typeof body.zari_grade === "string" && body.zari_grade.trim()
          ? body.zari_grade.trim()
          : "Tested Heritage Zari",
      length_meters: toFiniteNumber(body.length_meters, 5.5),
      blouse_included:
        body.blouse_included === undefined
          ? true
          : Boolean(body.blouse_included),
      blouse_length_meters: toFiniteNumber(body.blouse_length_meters, 0.9),
      care_instructions:
        typeof body.care_instructions === "string" &&
        body.care_instructions.trim()
          ? body.care_instructions.trim()
          : "Dry Clean Only. Store wrapped in breathable muslin.",
      hsn_code:
        typeof body.hsn_code === "string" && body.hsn_code.trim()
          ? body.hsn_code.trim()
          : "5007",
      gst_rate_percent: Math.max(0, toFiniteNumber(body.gst_rate_percent, 5)),
      base_price_inr: basePriceInr,
      compare_at_price_inr: toNullableNumber(body.compare_at_price_inr),
      is_featured: Boolean(body.is_featured),
      is_bridal_couture: Boolean(body.is_bridal_couture),
      is_active: body.is_active === undefined ? true : Boolean(body.is_active),
      rating_avg: 5.0,
      review_count: 0,
      fabric_stories: fabricStories,
      variants: variantsPayload.map((variant) => ({
        ...variant,
        id: `var-${randomUUID().slice(0, 8)}`,
        product_id: productId,
      })),
      created_at: nowIso,
      updated_at: nowIso,
    };

    demoStore.products.unshift(newProduct);
    await recordAdminActivity({
      actor_email: session.email ?? "admin@jivfashion.in",
      action: "created_product",
      section: "Catalog & Inventory",
      detail: `Added saree "${newProduct.title}" (${newProduct.variants.length} variant${newProduct.variants.length === 1 ? "" : "s"}).`,
    });
    revalidateProductCaches(newProduct.slug);

    return NextResponse.json({ product: newProduct }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to create product.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
