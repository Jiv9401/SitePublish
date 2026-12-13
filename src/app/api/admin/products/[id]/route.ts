import { randomUUID } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { getDemoStoreMutable } from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { FabricDetailStory, Product, ProductVariant } from "@/types/database";

interface VariantPatchInput {
  id?: unknown;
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

function toFiniteInt(val: unknown): number | undefined {
  if (val === undefined || val === null || val === "") return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : undefined;
}

function buildProductColumnPatch(body: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};

  if (typeof body.title === "string" && body.title.trim()) {
    patch.title = body.title.trim();
  }
  if (typeof body.slug === "string" && body.slug.trim()) {
    patch.slug = body.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }
  if (typeof body.subtitle === "string") {
    patch.subtitle = body.subtitle.trim();
  }
  if (typeof body.description === "string") {
    patch.description = body.description.trim();
  }
  if (typeof body.collection_id === "string" && body.collection_id.trim()) {
    patch.collection_id = body.collection_id.trim();
  }
  if (typeof body.fabric === "string" && body.fabric.trim()) {
    patch.fabric = body.fabric.trim();
  }
  if (typeof body.weave_origin === "string" && body.weave_origin.trim()) {
    patch.weave_origin = body.weave_origin.trim();
  }
  if (typeof body.zari_grade === "string" && body.zari_grade.trim()) {
    patch.zari_grade = body.zari_grade.trim();
  }
  if (body.length_meters !== undefined) {
    const n = Number(body.length_meters);
    if (Number.isFinite(n) && n > 0) patch.length_meters = n;
  }
  if (body.blouse_included !== undefined) {
    patch.blouse_included = Boolean(body.blouse_included);
  }
  if (body.blouse_length_meters !== undefined) {
    const n = Number(body.blouse_length_meters);
    if (Number.isFinite(n) && n >= 0) patch.blouse_length_meters = n;
  }
  if (typeof body.care_instructions === "string") {
    patch.care_instructions = body.care_instructions.trim();
  }
  if (typeof body.hsn_code === "string" && body.hsn_code.trim()) {
    patch.hsn_code = body.hsn_code.trim();
  }
  if (body.gst_rate_percent !== undefined) {
    const n = toFiniteInt(body.gst_rate_percent);
    if (n !== undefined) patch.gst_rate_percent = n;
  }
  if (body.base_price_inr !== undefined) {
    const n = toFiniteInt(body.base_price_inr);
    if (n !== undefined) patch.base_price_inr = n;
  }
  if (body.compare_at_price_inr !== undefined) {
    if (body.compare_at_price_inr === null || body.compare_at_price_inr === "") {
      patch.compare_at_price_inr = null;
    } else {
      const n = toFiniteInt(body.compare_at_price_inr);
      if (n !== undefined) patch.compare_at_price_inr = n > 0 ? n : null;
    }
  }
  if (body.is_featured !== undefined) {
    patch.is_featured = Boolean(body.is_featured);
  }
  if (body.is_bridal_couture !== undefined) {
    patch.is_bridal_couture = Boolean(body.is_bridal_couture);
  }
  if (body.is_active !== undefined) {
    patch.is_active = Boolean(body.is_active);
  }
  if (Array.isArray(body.fabric_stories)) {
    patch.fabric_stories = body.fabric_stories as FabricDetailStory[];
  }

  return patch;
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession();
    const { id } = await context.params;

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const productPatch = buildProductColumnPatch(body);
    const targetVariantId =
      typeof body.variantId === "string"
        ? body.variantId.trim()
        : typeof body.variant_id === "string"
          ? body.variant_id.trim()
          : undefined;
    const quickStock = toFiniteInt(body.stock_qty);
    const quickPrice = toFiniteInt(body.price_inr);
    const quickCogs = toFiniteInt(body.cogs_inr);
    const hasQuickVariantEdit =
      quickStock !== undefined ||
      quickPrice !== undefined ||
      quickCogs !== undefined;
    const incomingVariants = Array.isArray(body.variants)
      ? (body.variants as VariantPatchInput[])
      : null;

    const nowIso = new Date().toISOString();

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data: existingRow, error: fetchErr } = await admin
        .from("products")
        .select("*, variants:product_variants(*)")
        .eq("id", id)
        .maybeSingle();

      if (fetchErr) {
        return NextResponse.json({ error: fetchErr.message }, { status: 500 });
      }
      if (!existingRow) {
        return NextResponse.json(
          { error: "Product not found." },
          { status: 404 }
        );
      }

      const existingProduct = existingRow as unknown as Product;

      if (Object.keys(productPatch).length > 0) {
        const { error: updErr } = await admin
          .from("products")
          .update({ ...productPatch, updated_at: nowIso })
          .eq("id", id);
        if (updErr) {
          return NextResponse.json({ error: updErr.message }, { status: 500 });
        }
      }

      if (incomingVariants) {
        const existingIds = new Set(
          (existingProduct.variants ?? []).map((v) => v.id)
        );
        const keptIds = new Set<string>();
        let hasDefault = incomingVariants.some((v) => Boolean(v.is_default));

        for (let idx = 0; idx < incomingVariants.length; idx += 1) {
          const v = incomingVariants[idx];
          const vId = typeof v.id === "string" ? v.id.trim() : "";
          const isDef = Boolean(v.is_default) || (!hasDefault && idx === 0);
          if (!hasDefault && idx === 0) hasDefault = true;

          const primaryImg =
            typeof v.primary_image === "string" && v.primary_image.trim()
              ? v.primary_image.trim()
              : "https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=1100&q=85";

          const variantRow = {
            product_id: id,
            sku:
              typeof v.sku === "string" && v.sku.trim()
                ? v.sku.trim().toUpperCase()
                : `JIV-${Date.now().toString(36).toUpperCase().slice(-5)}-${idx + 1}`,
            color_name:
              typeof v.color_name === "string" && v.color_name.trim()
                ? v.color_name.trim()
                : "Signature Shade",
            color_hex:
              typeof v.color_hex === "string" && v.color_hex.trim()
                ? v.color_hex.trim()
                : "#461D28",
            price_inr:
              toFiniteInt(v.price_inr) ??
              (productPatch.base_price_inr as number | undefined) ??
              existingProduct.base_price_inr,
            compare_at_price_inr:
              v.compare_at_price_inr === null || v.compare_at_price_inr === ""
                ? null
                : (toFiniteInt(v.compare_at_price_inr) ?? null),
            cogs_inr: toFiniteInt(v.cogs_inr) ?? 0,
            stock_qty: toFiniteInt(v.stock_qty) ?? 0,
            primary_image: primaryImg,
            secondary_image:
              typeof v.secondary_image === "string" && v.secondary_image.trim()
                ? v.secondary_image.trim()
                : primaryImg,
            detail_images: Array.isArray(v.detail_images)
              ? v.detail_images.filter(
                  (img): img is string =>
                    typeof img === "string" && img.trim().length > 0
                )
              : [],
            preview_video_url:
              typeof v.preview_video_url === "string" &&
              v.preview_video_url.trim()
                ? v.preview_video_url.trim()
                : null,
            is_default: isDef,
          };

          if (vId && existingIds.has(vId)) {
            keptIds.add(vId);
            await admin
              .from("product_variants")
              .update(variantRow)
              .eq("id", vId)
              .eq("product_id", id);
          } else {
            await admin.from("product_variants").insert(variantRow);
          }
        }

        for (const oldId of existingIds) {
          if (!keptIds.has(oldId)) {
            await admin
              .from("product_variants")
              .delete()
              .eq("id", oldId)
              .eq("product_id", id);
          }
        }
      } else if (hasQuickVariantEdit) {
        const variants = existingProduct.variants ?? [];
        const variant =
          (targetVariantId
            ? variants.find((v) => v.id === targetVariantId)
            : undefined) ??
          variants.find((v) => v.is_default) ??
          variants[0];

        if (variant) {
          const variantPatch: Record<string, unknown> = {};
          if (quickStock !== undefined) variantPatch.stock_qty = quickStock;
          if (quickPrice !== undefined) variantPatch.price_inr = quickPrice;
          if (quickCogs !== undefined) variantPatch.cogs_inr = quickCogs;

          await admin
            .from("product_variants")
            .update(variantPatch)
            .eq("id", variant.id);

          if (
            quickPrice !== undefined &&
            variant.is_default &&
            productPatch.base_price_inr === undefined
          ) {
            await admin
              .from("products")
              .update({ base_price_inr: quickPrice, updated_at: nowIso })
              .eq("id", id);
          }
        }
      }

      const { data: updatedRow, error: reloadErr } = await admin
        .from("products")
        .select(
          "*, variants:product_variants(*), collection:collections(slug, name)"
        )
        .eq("id", id)
        .single();

      if (reloadErr || !updatedRow) {
        return NextResponse.json(
          { error: reloadErr?.message ?? "Failed to reload updated product." },
          { status: 500 }
        );
      }

      const col = (updatedRow as Record<string, unknown>).collection as {
        slug?: string;
        name?: string;
      } | null;

      const product: Product = {
        ...(updatedRow as unknown as Product),
        collection_slug: col?.slug,
        collection_name: col?.name,
      };

      revalidateProductCaches(product.slug);
      return NextResponse.json({ product });
    }

    // Demo Store mode
    const demoStore = getDemoStoreMutable();
    const index = demoStore.products.findIndex((p) => p.id === id);
    if (index === -1) {
      return NextResponse.json(
        { error: "Product not found." },
        { status: 404 }
      );
    }

    const current = demoStore.products[index];
    const nextCollectionId =
      (productPatch.collection_id as string | undefined) ??
      current.collection_id;
    const matchedCol = demoStore.collections.find(
      (c) => c.id === nextCollectionId
    );

    let nextVariants: ProductVariant[] = current.variants;

    if (incomingVariants) {
      let hasDefault = incomingVariants.some((v) => Boolean(v.is_default));
      nextVariants = incomingVariants.map((v, idx) => {
        const isDef = Boolean(v.is_default) || (!hasDefault && idx === 0);
        if (!hasDefault && idx === 0) hasDefault = true;

        const existingVar =
          typeof v.id === "string"
            ? current.variants.find((cv) => cv.id === v.id)
            : undefined;
        const primaryImg =
          typeof v.primary_image === "string" && v.primary_image.trim()
            ? v.primary_image.trim()
            : existingVar?.primary_image ||
              "https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=1100&q=85";

        return {
          id: existingVar?.id ?? `var-${randomUUID().slice(0, 8)}`,
          product_id: id,
          sku:
            typeof v.sku === "string" && v.sku.trim()
              ? v.sku.trim().toUpperCase()
              : existingVar?.sku ||
                `JIV-${Date.now().toString(36).toUpperCase().slice(-5)}-${idx + 1}`,
          color_name:
            typeof v.color_name === "string" && v.color_name.trim()
              ? v.color_name.trim()
              : existingVar?.color_name || "Signature Shade",
          color_hex:
            typeof v.color_hex === "string" && v.color_hex.trim()
              ? v.color_hex.trim()
              : existingVar?.color_hex || "#461D28",
          price_inr:
            toFiniteInt(v.price_inr) ??
            (productPatch.base_price_inr as number | undefined) ??
            existingVar?.price_inr ??
            current.base_price_inr,
          compare_at_price_inr:
            v.compare_at_price_inr === null || v.compare_at_price_inr === ""
              ? null
              : (toFiniteInt(v.compare_at_price_inr) ??
                existingVar?.compare_at_price_inr ??
                null),
          cogs_inr: toFiniteInt(v.cogs_inr) ?? existingVar?.cogs_inr ?? 0,
          stock_qty: toFiniteInt(v.stock_qty) ?? existingVar?.stock_qty ?? 0,
          primary_image: primaryImg,
          secondary_image:
            typeof v.secondary_image === "string" && v.secondary_image.trim()
              ? v.secondary_image.trim()
              : existingVar?.secondary_image || primaryImg,
          detail_images: Array.isArray(v.detail_images)
            ? v.detail_images.filter(
                (img): img is string =>
                  typeof img === "string" && img.trim().length > 0
              )
            : existingVar?.detail_images ?? [],
          preview_video_url:
            typeof v.preview_video_url === "string" &&
            v.preview_video_url.trim()
              ? v.preview_video_url.trim()
              : v.preview_video_url === null
                ? null
                : existingVar?.preview_video_url ?? null,
          is_default: isDef,
        };
      });
    } else if (hasQuickVariantEdit) {
      const targetVar =
        (targetVariantId
          ? current.variants.find((v) => v.id === targetVariantId)
          : undefined) ??
        current.variants.find((v) => v.is_default) ??
        current.variants[0];

      if (targetVar) {
        nextVariants = current.variants.map((v) =>
          v.id === targetVar.id
            ? {
                ...v,
                stock_qty: quickStock ?? v.stock_qty,
                price_inr: quickPrice ?? v.price_inr,
                cogs_inr: quickCogs ?? v.cogs_inr,
              }
            : v
        );

        if (
          quickPrice !== undefined &&
          targetVar.is_default &&
          productPatch.base_price_inr === undefined
        ) {
          productPatch.base_price_inr = quickPrice;
        }
      }
    }

    const updated: Product = {
      ...current,
      ...(productPatch as Partial<Product>),
      collection_slug: matchedCol?.slug ?? current.collection_slug,
      collection_name: matchedCol?.name ?? current.collection_name,
      variants: nextVariants,
      updated_at: nowIso,
    };

    demoStore.products[index] = updated;
    revalidateProductCaches(updated.slug);

    return NextResponse.json({ product: updated });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to update product.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession();
    const { id } = await context.params;

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data: existing } = await admin
        .from("products")
        .select("id, slug")
        .eq("id", id)
        .maybeSingle();

      if (!existing) {
        return NextResponse.json(
          { error: "Product not found." },
          { status: 404 }
        );
      }

      await admin.from("product_variants").delete().eq("product_id", id);
      const { error: deleteErr } = await admin
        .from("products")
        .delete()
        .eq("id", id);

      if (deleteErr) {
        // Fallback to archive if referenced by historical orders
        await admin
          .from("products")
          .update({ is_active: false, updated_at: new Date().toISOString() })
          .eq("id", id);
        revalidateProductCaches(existing.slug as string);
        return NextResponse.json({ deleted: false, archived: true, id });
      }

      revalidateProductCaches(existing.slug as string);
      return NextResponse.json({ deleted: true, id });
    }

    const demoStore = getDemoStoreMutable();
    const index = demoStore.products.findIndex((p) => p.id === id);
    if (index === -1) {
      return NextResponse.json(
        { error: "Product not found." },
        { status: 404 }
      );
    }

    const [removed] = demoStore.products.splice(index, 1);
    revalidateProductCaches(removed.slug);

    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to delete product.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
