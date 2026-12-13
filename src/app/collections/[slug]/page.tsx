import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  getPublicCollections,
  getPublicProducts,
  getPublicSiteSettings,
} from "@/lib/data/public-catalog";
import { SeasonalBanner } from "@/components/storefront/SeasonalBanner";
import { StorefrontHeader } from "@/components/storefront/StorefrontHeader";
import { StorefrontFooter } from "@/components/storefront/StorefrontFooter";
import { CollectionGalleryClient } from "@/components/storefront/CollectionGalleryClient";
import { ThemeSync } from "@/components/storefront/ThemeSync";
import type { Collection } from "@/types/database";

interface CollectionSlugPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  const collections = await getPublicCollections();
  return collections.map((collection) => ({ slug: collection.slug }));
}

export async function generateMetadata({
  params,
}: CollectionSlugPageProps): Promise<Metadata> {
  const { slug } = await params;
  const collections = await getPublicCollections();
  const collection = collections.find((c) => c.slug === slug);

  if (!collection) {
    return {
      title: "Collection Not Found | JIV FASHION",
    };
  }

  return {
    title: `${collection.name} | JIV FASHION`,
    description: collection.description,
  };
}

async function CollectionBySlugContent({
  collections,
  params,
}: {
  collections: Collection[];
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const collection = collections.find((c) => c.slug === slug);

  if (!collection) {
    notFound();
  }

  const products = await getPublicProducts({ collectionSlug: slug });

  return (
    <CollectionGalleryClient
      key={collection.slug}
      title={collection.name}
      subtitle={collection.subtitle}
      description={collection.description}
      products={products}
      activeSlug={collection.slug}
    />
  );
}

export default async function CollectionSlugPage({
  params,
}: CollectionSlugPageProps) {
  const [settings, collections] = await Promise.all([
    getPublicSiteSettings(),
    getPublicCollections(),
  ]);

  return (
    <div className="flex min-h-screen flex-col bg-[#FCF9F3] text-[#2D2020]">
      <ThemeSync themeId={settings.active_theme_id} />
      <SeasonalBanner announcementText={settings.announcement_text} />
      <StorefrontHeader />
      <main className="flex-1">
        <Suspense
          fallback={
            <div className="w-full">
              <div className="h-56 w-full bg-[#31121B]" />
              <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 md:px-10 md:py-12">
                <div className="h-10 w-64 max-w-full animate-pulse bg-[#F3EADD]" />
                <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4 lg:gap-5">
                  <div className="h-96 animate-pulse bg-[#F3EADD]" />
                  <div className="h-96 animate-pulse bg-[#F3EADD]" />
                  <div className="h-96 animate-pulse bg-[#F3EADD]" />
                  <div className="h-96 animate-pulse bg-[#F3EADD]" />
                </div>
              </div>
            </div>
          }
        >
          <CollectionBySlugContent collections={collections} params={params} />
        </Suspense>
      </main>
      <StorefrontFooter />
    </div>
  );
}
