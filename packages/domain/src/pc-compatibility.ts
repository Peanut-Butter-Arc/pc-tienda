import type {
  CompatibilityIssue,
  CompatibilityReport,
  CompatibilityWarning,
  PcBuildComponentInput,
  ProductCategory,
} from '@repo/contracts';

const SINGLETON_CATEGORIES: ReadonlyArray<{ category: ProductCategory; label: string }> = [
  { category: 'CPU', label: 'procesador' },
  { category: 'MOTHERBOARD', label: 'tarjeta madre' },
  { category: 'PSU', label: 'fuente de poder' },
  { category: 'CASE', label: 'gabinete' },
];

function findFirst(
  components: readonly PcBuildComponentInput[],
  category: ProductCategory,
): PcBuildComponentInput | undefined {
  return components.find((item) => item.category === category);
}

function checkSingletonCategories(
  components: readonly PcBuildComponentInput[],
  blockers: CompatibilityIssue[],
): void {
  for (const { category, label } of SINGLETON_CATEGORIES) {
    const count = components.filter((item) => item.category === category).length;
    if (count > 1) {
      blockers.push({
        code: 'DUPLICATE_SINGLETON_COMPONENT',
        severity: 'BLOCKER',
        categories: [category],
        message: `Solo se permite un ${label} por ensamble (seleccionados: ${count}).`,
      });
    }
  }
}

function checkCpuAndMotherboard(
  cpu: PcBuildComponentInput | undefined,
  motherboard: PcBuildComponentInput | undefined,
  blockers: CompatibilityIssue[],
): void {
  if (cpu?.specs.socket && motherboard?.specs.socket && cpu.specs.socket !== motherboard.specs.socket) {
    blockers.push({
      code: 'CPU_MOTHERBOARD_SOCKET_MISMATCH',
      severity: 'BLOCKER',
      categories: ['CPU', 'MOTHERBOARD'],
      message: `El procesador (${cpu.specs.socket}) no es compatible con el socket de la tarjeta madre (${motherboard.specs.socket}).`,
    });
  }
}

function checkRamCompatibility(
  motherboard: PcBuildComponentInput | undefined,
  ramSticks: readonly PcBuildComponentInput[],
  blockers: CompatibilityIssue[],
): void {
  if (!motherboard || ramSticks.length === 0) {
    return;
  }

  let totalModules = 0;
  let totalCapacityGb = 0;
  let hasCapacityInfo = false;

  for (const ram of ramSticks) {
    if (ram.specs.isLaptopRam) {
      blockers.push({
        code: 'RAM_FORM_FACTOR_MISMATCH',
        severity: 'BLOCKER',
        categories: ['RAM', 'MOTHERBOARD'],
        message: `La memoria ${ram.name} es formato portátil (SO-DIMM) o servidor (RDIMM) y no es compatible con tarjetas madre de escritorio.`,
      });
    }
    if (ram.specs.ramType && motherboard.specs.ramType && ram.specs.ramType !== motherboard.specs.ramType) {
      blockers.push({
        code: 'RAM_GENERATION_MISMATCH',
        severity: 'BLOCKER',
        categories: ['RAM', 'MOTHERBOARD'],
        message: `La memoria ${ram.name} (${ram.specs.ramType}) es incompatible con la tarjeta madre (${motherboard.specs.ramType}).`,
      });
    }
    totalModules += ram.specs.ramModules ?? 1;
    if (ram.specs.ramCapacityGb !== undefined) {
      totalCapacityGb += ram.specs.ramCapacityGb;
      hasCapacityInfo = true;
    }
  }

  if (motherboard.specs.ramSlots !== undefined && totalModules > motherboard.specs.ramSlots) {
    blockers.push({
      code: 'RAM_SLOTS_EXCEEDED',
      severity: 'BLOCKER',
      categories: ['RAM', 'MOTHERBOARD'],
      message: `Se seleccionaron ${totalModules} módulos RAM pero la tarjeta madre solo soporta ${motherboard.specs.ramSlots} ranuras.`,
    });
  }

  if (
    hasCapacityInfo &&
    motherboard.specs.maxRamCapacityGb !== undefined &&
    totalCapacityGb > motherboard.specs.maxRamCapacityGb
  ) {
    blockers.push({
      code: 'RAM_MAX_CAPACITY_EXCEEDED',
      severity: 'BLOCKER',
      categories: ['RAM', 'MOTHERBOARD'],
      message: `La capacidad total de RAM (${totalCapacityGb} GB) excede el máximo soportado por la tarjeta madre (${motherboard.specs.maxRamCapacityGb} GB).`,
    });
  }
}

function checkPhysicalCaseClearances(
  motherboard: PcBuildComponentInput | undefined,
  gpu: PcBuildComponentInput | undefined,
  pcCase: PcBuildComponentInput | undefined,
  blockers: CompatibilityIssue[],
  warnings: CompatibilityWarning[],
): void {
  if (
    motherboard?.specs.formFactor &&
    pcCase?.specs.supportedFormFactors &&
    !pcCase.specs.supportedFormFactors.includes(motherboard.specs.formFactor)
  ) {
    blockers.push({
      code: 'MOTHERBOARD_CASE_FORM_FACTOR_MISMATCH',
      severity: 'BLOCKER',
      categories: ['MOTHERBOARD', 'CASE'],
      message: `El gabinete no soporta tarjetas madre factor de forma ${motherboard.specs.formFactor}.`,
    });
  }

  if (gpu?.specs.gpuLengthMm !== undefined && pcCase?.specs.maxGpuLengthMm !== undefined) {
    if (gpu.specs.gpuLengthMm > pcCase.specs.maxGpuLengthMm) {
      blockers.push({
        code: 'GPU_LENGTH_EXCEEDS_CASE',
        severity: 'BLOCKER',
        categories: ['GPU', 'CASE'],
        message: `La GPU (${gpu.specs.gpuLengthMm} mm) excede el largo máximo permitido por el gabinete (${pcCase.specs.maxGpuLengthMm} mm).`,
      });
    } else if (gpu.specs.gpuLengthMm >= pcCase.specs.maxGpuLengthMm - 15) {
      warnings.push({
        code: 'GPU_TIGHT_CLEARANCE',
        severity: 'WARNING',
        categories: ['GPU', 'CASE'],
        message: `Holgura ajustada de GPU (${gpu.specs.gpuLengthMm} mm vs ${pcCase.specs.maxGpuLengthMm} mm máx).`,
      });
    }
  }
}

function checkCoolerCompatibility(
  cpu: PcBuildComponentInput | undefined,
  cooler: PcBuildComponentInput | undefined,
  pcCase: PcBuildComponentInput | undefined,
  blockers: CompatibilityIssue[],
  warnings: CompatibilityWarning[],
): void {
  if (!cooler) {
    return;
  }

  if (
    cpu?.specs.socket &&
    cooler.specs.supportedSockets &&
    !cooler.specs.supportedSockets.includes(cpu.specs.socket)
  ) {
    blockers.push({
      code: 'COOLER_SOCKET_UNSUPPORTED',
      severity: 'BLOCKER',
      categories: ['COOLER', 'CPU'],
      message: `El enfriamiento ${cooler.name} no es compatible con el socket ${cpu.specs.socket}.`,
    });
  }

  if (
    cooler.specs.coolerHeightMm !== undefined &&
    pcCase?.specs.maxCoolerHeightMm !== undefined &&
    cooler.specs.coolerHeightMm > pcCase.specs.maxCoolerHeightMm
  ) {
    blockers.push({
      code: 'COOLER_HEIGHT_EXCEEDS_CASE',
      severity: 'BLOCKER',
      categories: ['COOLER', 'CASE'],
      message: `La altura del disipador (${cooler.specs.coolerHeightMm} mm) supera el máximo del gabinete (${pcCase.specs.maxCoolerHeightMm} mm).`,
    });
  }

  if (
    cooler.specs.radiatorSizeMm !== undefined &&
    pcCase?.specs.supportedRadiatorSizesMm &&
    !pcCase.specs.supportedRadiatorSizesMm.includes(cooler.specs.radiatorSizeMm)
  ) {
    blockers.push({
      code: 'RADIATOR_SIZE_UNSUPPORTED',
      severity: 'BLOCKER',
      categories: ['COOLER', 'CASE'],
      message: `El gabinete no soporta radiadores de ${cooler.specs.radiatorSizeMm} mm.`,
    });
  }

  if (
    cpu?.specs.tdpWatts !== undefined &&
    cooler.specs.coolerTdpRatingWatts !== undefined &&
    cooler.specs.coolerTdpRatingWatts < cpu.specs.tdpWatts
  ) {
    warnings.push({
      code: 'COOLER_UNDER_RATED_FOR_CPU',
      severity: 'WARNING',
      categories: ['COOLER', 'CPU'],
      message: `El disipador (${cooler.specs.coolerTdpRatingWatts}W TDP) está por debajo del TDP del CPU (${cpu.specs.tdpWatts}W).`,
    });
  }
}

function checkStorageSlots(
  motherboard: PcBuildComponentInput | undefined,
  pcCase: PcBuildComponentInput | undefined,
  storageDevices: readonly PcBuildComponentInput[],
  blockers: CompatibilityIssue[],
): void {
  const nvmeCount = storageDevices.filter((item) =>
    item.specs.storageInterface?.startsWith('NVME_'),
  ).length;
  const sataCount = storageDevices.filter((item) =>
    item.specs.storageInterface?.startsWith('SATA_'),
  ).length;

  if (motherboard?.specs.m2Slots !== undefined && nvmeCount > motherboard.specs.m2Slots) {
    blockers.push({
      code: 'M2_SLOTS_EXCEEDED',
      severity: 'BLOCKER',
      categories: ['STORAGE', 'MOTHERBOARD'],
      message: `Se seleccionaron ${nvmeCount} SSDs M.2 NVMe pero la tarjeta madre solo tiene ${motherboard.specs.m2Slots} ranuras M.2.`,
    });
  }

  if (pcCase?.specs.sataBays !== undefined && sataCount > pcCase.specs.sataBays) {
    blockers.push({
      code: 'SATA_BAYS_EXCEEDED',
      severity: 'BLOCKER',
      categories: ['STORAGE', 'CASE'],
      message: `Se seleccionaron ${sataCount} unidades SATA pero el gabinete solo cuenta con ${pcCase.specs.sataBays} bahías.`,
    });
  }
}

function evaluatePowerAndPsu(
  cpu: PcBuildComponentInput | undefined,
  gpu: PcBuildComponentInput | undefined,
  psu: PcBuildComponentInput | undefined,
  blockers: CompatibilityIssue[],
  warnings: CompatibilityWarning[],
): { estimatedPeakWattage: number; recommendedPsuWattage: number } {
  const cpuTdp = cpu?.specs.tdpWatts ?? 0;
  const gpuTdp = gpu?.specs.tdpWatts ?? 0;
  const baseSystemWatts = 75;
  const estimatedPeakWattage = cpuTdp + gpuTdp + baseSystemWatts;
  const gpuMinPsu = gpu?.specs.recommendedPsuWatts ?? 0;
  const headroomWatts = Math.ceil((estimatedPeakWattage * 1.35) / 50) * 50;
  const recommendedPsuWattage = Math.max(headroomWatts, gpuMinPsu, 450);

  if (psu?.specs.psuWattage !== undefined) {
    if (psu.specs.psuWattage < estimatedPeakWattage) {
      blockers.push({
        code: 'PSU_INSUFFICIENT_WATTAGE',
        severity: 'BLOCKER',
        categories: ['PSU', 'CPU', 'GPU'],
        message: `Fuente de ${psu.specs.psuWattage}W insuficiente para el consumo pico estimado (${estimatedPeakWattage}W; recomendado ${recommendedPsuWattage}W).`,
      });
    } else if (psu.specs.psuWattage < recommendedPsuWattage) {
      warnings.push({
        code: 'PSU_LOW_HEADROOM',
        severity: 'WARNING',
        categories: ['PSU'],
        message: `Fuente de ${psu.specs.psuWattage}W operativa pero por debajo del recomendado ideal (${recommendedPsuWattage}W).`,
      });
    }
  }

  if (gpu?.specs.requires12Vhpwr === true && psu?.specs.has12Vhpwr === false) {
    warnings.push({
      code: 'PSU_REQUIRES_12VHPWR_ADAPTER',
      severity: 'WARNING',
      categories: ['PSU', 'GPU'],
      message: 'La GPU requiere conector nativo 12VHPWR/12V-2x6; se necesitará el adaptador incluido con la GPU.',
    });
  }

  return { estimatedPeakWattage, recommendedPsuWattage };
}

/**
 * R-DROP-05: Motor determinista de validación de compatibilidad para armado de PCs.
 * Ejecutado tanto en UI (feedback instantáneo) como autoritativamente en servidor.
 */
export function validatePcBuildCompatibility(
  components: readonly PcBuildComponentInput[],
): CompatibilityReport {
  if (components.length === 0) {
    return {
      compatible: false,
      blockers: [
        {
          code: 'EMPTY_BUILD',
          severity: 'BLOCKER',
          categories: ['CPU'],
          message: 'El armado debe incluir al menos un componente.',
        },
      ],
      warnings: [],
      estimatedPeakWattage: 0,
      recommendedPsuWattage: 0,
    };
  }

  const blockers: CompatibilityIssue[] = [];
  const warnings: CompatibilityWarning[] = [];

  checkSingletonCategories(components, blockers);

  const cpu = findFirst(components, 'CPU');
  const motherboard = findFirst(components, 'MOTHERBOARD');
  const ramSticks = components.filter((item) => item.category === 'RAM');
  const gpu = findFirst(components, 'GPU');
  const pcCase = findFirst(components, 'CASE');
  const psu = findFirst(components, 'PSU');
  const cooler = findFirst(components, 'COOLER');
  const storageDevices = components.filter((item) => item.category === 'STORAGE');

  checkCpuAndMotherboard(cpu, motherboard, blockers);
  checkRamCompatibility(motherboard, ramSticks, blockers);
  checkPhysicalCaseClearances(motherboard, gpu, pcCase, blockers, warnings);
  checkCoolerCompatibility(cpu, cooler, pcCase, blockers, warnings);
  checkStorageSlots(motherboard, pcCase, storageDevices, blockers);

  const { estimatedPeakWattage, recommendedPsuWattage } = evaluatePowerAndPsu(
    cpu,
    gpu,
    psu,
    blockers,
    warnings,
  );

  const missingCore: string[] = [];
  if (!cpu) missingCore.push('CPU');
  if (!motherboard) missingCore.push('MOTHERBOARD');
  if (ramSticks.length === 0) missingCore.push('RAM');
  if (storageDevices.length === 0) missingCore.push('STORAGE');
  if (!psu) missingCore.push('PSU');
  if (!pcCase) missingCore.push('CASE');

  if (missingCore.length > 0) {
    warnings.push({
      code: 'INCOMPLETE_CORE_COMPONENTS',
      severity: 'WARNING',
      categories: missingCore,
      message: `Faltan componentes esenciales para un equipo funcional: ${missingCore.join(', ')}.`,
    });
  }

  return {
    compatible: blockers.length === 0,
    blockers,
    warnings,
    estimatedPeakWattage,
    recommendedPsuWattage,
  };
}
