import { bffClient } from '@/lib/bff-client';
import { CartClient } from '@/components/storefront/cart-client';

export const dynamic = 'force-dynamic';

export default async function CarritoPage() {
  const { products } = await bffClient.catalog.list();
  const initialCatalog = products.filter(
    (p) => p.category === 'SERVICE' || p.id === 'srv_ensamble_pro',
  );
  return (
    <div className="mx-auto w-full max-w-[1260px] px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      <CartClient catalog={initialCatalog} />
    </div>
  );
}
