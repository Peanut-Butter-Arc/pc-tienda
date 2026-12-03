import {
  CompatibilityIssue,
  CompatibilityReport,
  CompatibilityWarning,
  PcBuildComponentInput,
} from '../contracts';

/**
 * R-DROP-05: Motor determinista de compatibilidad de hardware PC.
 * Ejecutado idénticamente en UI (feedback instantáneo) y servidor (fuente autoritativa).
 */
export function validatePcBuildCompatibility(
  components: PcBuildComponentInput[]
): CompatibilityReport {
  const blockers: CompatibilityIssue[] = [];
  const warnings: CompatibilityWarning[] = [];

  const cpu = components.find((c) => c.category === 'CPU');
  const motherboard = components.find((c) => c.category === 'MOTHERBOARD');
  const ramSticks = components.filter((c) => c.category === 'RAM');
  const gpu = components.find((c) => c.category === 'GPU');
  const pcCase = components.find((c) => c.category === 'CASE');
  const psu = components.find((c) => c.category === 'PSU');
  const cooler = components.find((c) => c.category === 'COOLER');
  const storage = components.find((c) => c.category === 'STORAGE');

  // 1. Socket CPU vs Motherboard
  if (cpu?.specs.socket && motherboard?.specs.socket) {
    if (cpu.specs.socket !== motherboard.specs.socket) {
      blockers.push({
        code: 'CPU_MOTHERBOARD_SOCKET_MISMATCH',
        severity: 'BLOCKER',
        categories: ['CPU', 'MOTHERBOARD'],
        message: `El procesador (${cpu.specs.socket}) es incompatible con la tarjeta madre (${motherboard.specs.socket}).`,
      });
    }
  }

  // 2. Generación RAM vs Motherboard + cantidad de slots
  if (motherboard && ramSticks.length > 0) {
    const totalModules = ramSticks.reduce(
      (sum, item) => sum + (item.specs.ramModules ?? 1),
      0
    );

    for (const ram of ramSticks) {
      if (ram.specs.isLaptopRam) {
        blockers.push({
          code: 'RAM_FORM_FACTOR_MISMATCH',
          severity: 'BLOCKER',
          categories: ['RAM', 'MOTHERBOARD'],
          message: `La memoria ${ram.name} es formato SO-DIMM/RDIMM (portátil o servidor) y no es compatible con tarjetas madre de escritorio.`,
        });
      }
      if (ram.specs.ramType && motherboard.specs.ramType && ram.specs.ramType !== motherboard.specs.ramType) {
        blockers.push({
          code: 'RAM_GENERATION_MISMATCH',
          severity: 'BLOCKER',
          categories: ['RAM', 'MOTHERBOARD'],
          message: `La memoria ${ram.name} (${ram.specs.ramType}) no es compatible con la tarjeta madre (${motherboard.specs.ramType}).`,
        });
      }
    }

    if (motherboard.specs.ramSlots && totalModules > motherboard.specs.ramSlots) {
      blockers.push({
        code: 'RAM_SLOTS_EXCEEDED',
        severity: 'BLOCKER',
        categories: ['RAM', 'MOTHERBOARD'],
        message: `Se seleccionaron ${totalModules} módulos de RAM pero la tarjeta madre solo tiene ${motherboard.specs.ramSlots} ranuras DIMM.`,
      });
    }
  }

  // 3. Longitud de GPU vs espacio máximo en Gabinete
  if (gpu?.specs.gpuLengthMm && pcCase?.specs.maxGpuLengthMm) {
    if (gpu.specs.gpuLengthMm > pcCase.specs.maxGpuLengthMm) {
      blockers.push({
        code: 'GPU_LENGTH_EXCEEDS_CASE',
        severity: 'BLOCKER',
        categories: ['GPU', 'CASE'],
        message: `La GPU mide ${gpu.specs.gpuLengthMm} mm y excede el máximo del gabinete (${pcCase.specs.maxGpuLengthMm} mm).`,
      });
    } else if (gpu.specs.gpuLengthMm >= pcCase.specs.maxGpuLengthMm - 15) {
      warnings.push({
        code: 'GPU_TIGHT_CLEARANCE',
        severity: 'WARNING',
        categories: ['GPU', 'CASE'],
        message: `Espacio ajustado para GPU (${gpu.specs.gpuLengthMm} mm vs ${pcCase.specs.maxGpuLengthMm} mm máx). Considera verificar espacio si usas radiador frontal.`,
      });
    }
  }

  // 4. Factor de forma Motherboard vs Gabinete
  if (motherboard?.specs.formFactor && pcCase?.specs.supportedFormFactors) {
    if (!pcCase.specs.supportedFormFactors.includes(motherboard.specs.formFactor)) {
      blockers.push({
        code: 'MOTHERBOARD_CASE_FORM_FACTOR_MISMATCH',
        severity: 'BLOCKER',
        categories: ['MOTHERBOARD', 'CASE'],
        message: `El gabinete no soporta tarjetas madre de factor de forma ${motherboard.specs.formFactor}.`,
      });
    }
  }

  // 5. Enfriamiento / Cooler vs Socket y Gabinete
  if (cooler) {
    if (
      cpu?.specs.socket &&
      cooler.specs.supportedSockets &&
      !cooler.specs.supportedSockets.includes(cpu.specs.socket)
    ) {
      blockers.push({
        code: 'COOLER_SOCKET_UNSUPPORTED',
        severity: 'BLOCKER',
        categories: ['COOLER', 'CPU'],
        message: `El disipador ${cooler.name} no incluye soporte para el socket ${cpu.specs.socket}.`,
      });
    }
    if (cooler.specs.coolerHeightMm && pcCase?.specs.maxCoolerHeightMm) {
      if (cooler.specs.coolerHeightMm > pcCase.specs.maxCoolerHeightMm) {
        blockers.push({
          code: 'COOLER_HEIGHT_EXCEEDS_CASE',
          severity: 'BLOCKER',
          categories: ['COOLER', 'CASE'],
          message: `La altura del disipador (${cooler.specs.coolerHeightMm} mm) supera el límite del gabinete (${pcCase.specs.maxCoolerHeightMm} mm).`,
        });
      }
    }
  }

  // 6. Cálculo de consumo pico (Watts) y PSU recomendada
  const cpuTdp = cpu?.specs.tdpWatts ?? 0;
  const gpuTdp = gpu?.specs.tdpWatts ?? 0;
  const baseSystemWatts = components.length > 0 ? 75 : 0; // Board, RAM, NVMe, ventiladores
  const estimatedPeakWattage = cpuTdp + gpuTdp + baseSystemWatts;
  const gpuRecommended = gpu?.specs.recommendedPsuWatts ?? 0;
  const calculatedRecommended = Math.ceil((estimatedPeakWattage * 1.35) / 50) * 50;
  const recommendedPsuWattage = Math.max(calculatedRecommended, gpuRecommended, components.length > 0 ? 450 : 0);

  if (psu?.specs.psuWattage) {
    if (psu.specs.psuWattage < estimatedPeakWattage) {
      blockers.push({
        code: 'PSU_INSUFFICIENT_WATTAGE',
        severity: 'BLOCKER',
        categories: ['PSU', 'GPU', 'CPU'],
        message: `Fuente de ${psu.specs.psuWattage}W insuficiente: el pico estimado del ensamble es ${estimatedPeakWattage}W (mínimo recomendado ${recommendedPsuWattage}W).`,
      });
    } else if (psu.specs.psuWattage < recommendedPsuWattage) {
      warnings.push({
        code: 'PSU_LOW_HEADROOM',
        severity: 'WARNING',
        categories: ['PSU'],
        message: `Fuente de ${psu.specs.psuWattage}W operativa pero por debajo del margen ideal recomendado (${recommendedPsuWattage}W).`,
      });
    }
  }

  // 7. Advertencia si faltan componentes esenciales para un armado completo
  const missingCore: string[] = [];
  if (!cpu) missingCore.push('Procesador');
  if (!motherboard) missingCore.push('Tarjeta Madre');
  if (ramSticks.length === 0) missingCore.push('Memoria RAM');
  if (!storage) missingCore.push('Almacenamiento');
  if (!psu) missingCore.push('Fuente de Poder');
  if (!pcCase) missingCore.push('Gabinete');

  if (missingCore.length > 0 && components.length > 0) {
    warnings.push({
      code: 'INCOMPLETE_CORE_COMPONENTS',
      severity: 'WARNING',
      categories: missingCore,
      message: `Faltan componentes base para una PC funcional: ${missingCore.join(', ')}.`,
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
