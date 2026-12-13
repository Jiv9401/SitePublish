import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SEED_PRODUCTS } from "@/data/seed";
import {
  getPublicProductBySlug,
  getPublicProductReviews,
  getPublicProducts,
  getPublicSiteSettings,
} from "@/lib/data/public-catalog";
import { SeasonalBanner } from "@/components/storefront/SeasonalBanner";
import { StorefrontHeader } from "@/components/storefront/StorefrontHeader";
import { StorefrontFooter } from "@/components/storefront/StorefrontFooter";
import { ProductDetailClient } from "@/components/storefront/ProductDetailClient";
import { ThemeSync } from "@/components/storefront/ThemeSync";
import type { SiteSettings } from "@/types/database";

interface SareeSlugPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  const products = await getPublicProducts();
  const slugs = products.map((product) => ({ slug: product.slug }));
  if (slugs.length > 0) {
    return slugs;
  }
  return SEED_PRODUCTS.filter((product) => product.is_active).map(
    (product) => ({ slug: product.slug })
  );
}

export async function generateMetadata({
  params,
}: SareeSlugPageProps): Promise<Metadata> {
  const { slug } = await params;
  const product = await getPublicProductBySlug(slug);

  if (!product) {
    return {
      title: "Saree Not Found | JIV FASHION",
    };
  }

  const defaultVariant =
    product.variants.find((v) => v.is_default) ?? product.variants[0];

  return {
    title: `${product.title} | JIV FASHION`,
    description: `${product.subtitle} — ${product.description}`,
    openGraph: defaultVariant?.primary_image
      ? {
          title: `${product.title} | JIV FASHION`,
          description: product.subtitle,
          images: [{ url: defaultVariant.primary_image }],
        }
      : undefined,
  };
}

function ProductDetailLoadingFallback() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="grid gap-10 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <div className="aspect-[3/4] w-full animate-pulse border border-[#E7DED2] bg-[#F3EADD]" />
          <div className="flex gap-3">
            <div className="aspect-[3/4] w-20 animate-pulse bg-[#F3EADD]" />
            <div className="aspect-[3/4] w-20 animate-pulse bg-[#F3EADD]" />
            <div className="aspect-[3/4] w-20 animate-pulse bg-[#F3EADD]" />
          </div>
        </div>
        <div className="space-y-5 lg:col-span-5">
          <div className="h-6 w-40 animate-pulse bg-[#F3EADD]" />
          <div className="h-10 w-3/4 animate-pulse bg-[#F3EADD]" />
          <div className="h-5 w-1/2 animate-pulse bg-[#F3EADD]" />
          <div className="h-24 w-full animate-pulse bg-[#F3EADD]" />
          <div className="h-36 w-full animate-pulse bg-[#F3EADD]" />
          <div className="h-12 w-full animate-pulse bg-[#F3EADD]" />
        </div>
      </div>
    </div>
  );
}

async function ProductDetailContent({
  params,
  settings,
}: {
  params: Promise<{ slug: string }>;
  settings: SiteSettings;
}) {
  const { slug } = await params;
  const product = await getPublicProductBySlug(slug);

  if (!product) {
    notFound();
  }

  const [reviews, allProducts] = await Promise.all([
    getPublicProductReviews(product.id),
    getPublicProducts(),
  ]);

  const sameCollection = allProducts.filter(
    (item) =>
      item.id !== product.id &&
      (item.collection_id === product.collection_id ||
        (product.collection_slug &&
          item.collection_slug === product.collection_slug))
  );
  const otherProducts = allProducts.filter(
    (item) =>
      item.id !== product.id &&
      !sameCollection.some((same) => same.id === item.id)
  );
  const relatedProducts = [...sameCollection, ...otherProducts].slice(0, 4);

  return (
    <ProductDetailClient
      key={product.id}
      product={product}
      relatedProducts={relatedProducts}
      reviews={reviews}
      settings={settings}
    />
  );
}

export default async function SareeDetailPage({ params }: SareeSlugPageProps) {
  const settings = await getPublicSiteSettings();

  return (
    <div className="flex min-h-screen flex-col bg-[#FCF9F3] pb-24 text-[#2D2020] md:pb-0">
      <ThemeSync themeId={settings.active_theme_id} />
      <SeasonalBanner announcementText={settings.announcement_text} />
      <StorefrontHeader />
      <main className="flex-1">
        <Suspense fallback={<ProductDetailLoadingFallback />}>
          <ProductDetailContent params={params} settings={settings} />
        </Suspense>
      </main>
      <StorefrontFooter />
    </div>
  );
}
