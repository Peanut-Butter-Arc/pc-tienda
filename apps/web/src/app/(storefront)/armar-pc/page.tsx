import { bffClient } from '@/lib/bff-client';
import { PC_BUILDER_CATEGORIES } from '@/lib/ct-catalog-store';
import { PcBuilderClient } from '@/components/pc-builder/pc-builder-client';

export const dynamic = 'force-dynamic';

const PC_CAT_SET = new Set(PC_BUILDER_CATEGORIES);

export default async function ArmarPcPage() {
  const { products } = await bffClient.catalog.list();
  const assemblyService =
    products.find((p) => p.id === 'prod_service_assembly' || p.category === 'SERVICE') ?? null;
  const builderComponents = products.filter((p) => PC_CAT_SET.has(p.category));

  return (
    <div className="mx-auto w-full max-w-[1260px] px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      <PcBuilderClient
        initialProducts={builderComponents}
        assemblyService={assemblyService}
        preferredWarehouse={process.env.CT_PREFERRED_WAREHOUSE?.trim() || '27A'}
      />
    </div>
  );
}
