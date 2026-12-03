import { notFound } from 'next/navigation';
import { bffClient } from '@/lib/bff-client';
import { ProductDetailClient } from '@/components/storefront/product-detail-client';

export const dynamic = 'force-dynamic';

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = await bffClient.catalog.getBySlug(slug);
  if (!product) {
    notFound();
  }

  return (
    <div className="mx-auto w-full max-w-[1260px] px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      <ProductDetailClient initialProduct={product} />
    </div>
  );
}
