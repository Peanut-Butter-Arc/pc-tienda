import type { CompatibilityReport, PcBuildComponentInput } from '@repo/contracts';
import { validatePcBuildCompatibility } from '@repo/domain';
import {
  IncompatiblePcBuildError,
  type AssemblyComponentSpec,
} from '../contracts/index.js';

export interface AssemblyCompatibilityResult {
  compatible: boolean;
  blockers: Array<{ code: string; message: string; productIds: string[] }>;
  warnings: Array<{ code: string; message: string; categories: string[] }>;
  estimatedPeakWattage: number;
  recommendedPsuWattage: number;
}

function toDomainBuildInput(component: AssemblyComponentSpec): PcBuildComponentInput {
  return {
    productId: component.productId,
    name: component.name,
    category: component.category,
    specs: {
      ...(component.socket !== undefined ? { socket: component.socket } : {}),
      ...(component.ramType !== undefined ? { ramType: component.ramType } : {}),
      ...(component.ramSlots !== undefined ? { ramSlots: component.ramSlots } : {}),
      ...(component.ramModulesCount !== undefined ? { ramModules: component.ramModulesCount } : {}),
      ...(component.formFactor !== undefined ? { formFactor: component.formFactor } : {}),
      ...(component.supportedFormFactors !== undefined
        ? { supportedFormFactors: component.supportedFormFactors }
        : {}),
      ...(component.tdpWatts !== undefined ? { tdpWatts: component.tdpWatts } : {}),
      ...(component.gpuLengthMm !== undefined ? { gpuLengthMm: component.gpuLengthMm } : {}),
      ...(component.maxGpuLengthMm !== undefined
        ? { maxGpuLengthMm: component.maxGpuLengthMm }
        : {}),
      ...(component.psuWattage !== undefined ? { psuWattage: component.psuWattage } : {}),
      ...(component.coolerHeightMm !== undefined
        ? { coolerHeightMm: component.coolerHeightMm }
        : {}),
      ...(component.maxCoolerHeightMm !== undefined
        ? { maxCoolerHeightMm: component.maxCoolerHeightMm }
        : {}),
    },
  };
}

/**
 * R-DROP-05: Validación canónica de ensamble usando el motor determinista de @repo/domain.
 */
export function validateWorkshopPcBuild(
  components: readonly PcBuildComponentInput[],
): CompatibilityReport {
  return validatePcBuildCompatibility(components);
}

/**
 * R-DROP-05: Validación de armado de PC en taller antes de iniciar ensamblaje en banco.
 */
export function validateAssemblyComponents(
  components: AssemblyComponentSpec[],
): AssemblyCompatibilityResult {
  const mapped = components.map(toDomainBuildInput);
  const report = validatePcBuildCompatibility(mapped);

  const blockers = report.blockers.map((issue) => ({
    code: issue.code,
    message: issue.message,
    productIds: components
      .filter((c) => issue.categories.includes(c.category))
      .map((c) => c.productId),
  }));

  return {
    compatible: report.compatible,
    blockers,
    warnings: report.warnings.map((w) => ({
      code: w.code,
      message: w.message,
      categories: w.categories,
    })),
    estimatedPeakWattage: report.estimatedPeakWattage,
    recommendedPsuWattage: report.recommendedPsuWattage,
  };
}

export function assertAssemblyComponentsCompatible(
  components: AssemblyComponentSpec[],
  correlationId?: string,
): AssemblyCompatibilityResult {
  const result = validateAssemblyComponents(components);
  if (!result.compatible) {
    throw new IncompatiblePcBuildError(
      result.blockers.map((b) => b.message).join('; '),
      { blockers: result.blockers },
      correlationId,
    );
  }
  return result;
}
