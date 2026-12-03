import type { PcBuildComponentInput } from '@repo/contracts';
import { describe, expect, it } from 'vitest';
import { validatePcBuildCompatibility } from './index.js';

const baseCpu: PcBuildComponentInput = {
  productId: 'cpu-am5',
  name: 'Ryzen 7 7800X3D',
  category: 'CPU',
  specs: { socket: 'AM5', tdpWatts: 120 },
};

const baseBoard: PcBuildComponentInput = {
  productId: 'mobo-am5',
  name: 'B650 AORUS Elite AX',
  category: 'MOTHERBOARD',
  specs: {
    socket: 'AM5',
    formFactor: 'ATX',
    ramType: 'DDR5',
    ramSlots: 4,
    maxRamCapacityGb: 128,
    m2Slots: 2,
  },
};

const baseRam: PcBuildComponentInput = {
  productId: 'ram-ddr5',
  name: '32GB DDR5 6000',
  category: 'RAM',
  specs: { ramType: 'DDR5', ramModules: 2, ramCapacityGb: 32 },
};

const baseGpu: PcBuildComponentInput = {
  productId: 'gpu-4070',
  name: 'RTX 4070 Super',
  category: 'GPU',
  specs: { tdpWatts: 220, gpuLengthMm: 300, recommendedPsuWatts: 650, requires12Vhpwr: true },
};

const baseCase: PcBuildComponentInput = {
  productId: 'case-atx',
  name: 'NZXT H7 Flow',
  category: 'CASE',
  specs: {
    supportedFormFactors: ['ATX', 'MICRO_ATX', 'MINI_ITX'],
    maxGpuLengthMm: 365,
    maxCoolerHeightMm: 185,
    supportedRadiatorSizesMm: [240, 280, 360],
    sataBays: 2,
  },
};

const basePsu: PcBuildComponentInput = {
  productId: 'psu-750',
  name: 'Corsair RM750e',
  category: 'PSU',
  specs: { psuWattage: 750, has12Vhpwr: true },
};

const baseCooler: PcBuildComponentInput = {
  productId: 'cooler-ak620',
  name: 'DeepCool AK620',
  category: 'COOLER',
  specs: {
    supportedSockets: ['AM5', 'LGA1700'],
    coolerHeightMm: 160,
    coolerTdpRatingWatts: 260,
  },
};

const baseStorage: PcBuildComponentInput = {
  productId: 'ssd-nvme',
  name: 'WD Black SN850X 1TB',
  category: 'STORAGE',
  specs: { storageInterface: 'NVME_GEN4', capacityGb: 1000 },
};

describe('pc-compatibility', () => {
  it('approves a completely compatible build with zero blockers and zero warnings', () => {
    const report = validatePcBuildCompatibility([
      baseCpu,
      baseBoard,
      baseRam,
      baseGpu,
      baseCase,
      basePsu,
      baseCooler,
      baseStorage,
    ]);
    expect(report.compatible).toBe(true);
    expect(report.blockers).toHaveLength(0);
    expect(report.warnings).toHaveLength(0);
    expect(report.estimatedPeakWattage).toBe(415);
    expect(report.recommendedPsuWattage).toBe(650);
  });

  it('rejects empty builds and duplicate singleton components', () => {
    const empty = validatePcBuildCompatibility([]);
    expect(empty.compatible).toBe(false);
    expect(empty.blockers[0]?.code).toBe('EMPTY_BUILD');

    const boardOnly = validatePcBuildCompatibility([baseBoard]);
    expect(boardOnly.compatible).toBe(true);
    expect(boardOnly.warnings.some((w) => w.code === 'INCOMPLETE_CORE_COMPONENTS')).toBe(true);
    expect(boardOnly.estimatedPeakWattage).toBe(75);

    const dup = validatePcBuildCompatibility([baseCpu, baseCpu]);
    expect(dup.compatible).toBe(false);
    expect(dup.blockers.some((b) => b.code === 'DUPLICATE_SINGLETON_COMPONENT')).toBe(true);
  });

  it('blocks CPU/Motherboard, RAM, Form Factor, GPU length, Cooler, and Storage mismatches', () => {
    const am4Board: PcBuildComponentInput = {
      ...baseBoard,
      specs: {
        socket: 'AM4',
        formFactor: 'ATX',
        ramType: 'DDR4',
        ramSlots: 2,
        maxRamCapacityGb: 64,
        m2Slots: 1,
      },
    };
    const itxCase: PcBuildComponentInput = {
      ...baseCase,
      specs: {
        supportedFormFactors: ['MINI_ITX'],
        maxGpuLengthMm: 280,
        maxCoolerHeightMm: 140,
        supportedRadiatorSizesMm: [120],
        sataBays: 1,
      },
    };
    const bigAio: PcBuildComponentInput = {
      ...baseCooler,
      specs: {
        supportedSockets: ['LGA1700'],
        coolerHeightMm: 160,
        radiatorSizeMm: 360,
        coolerTdpRatingWatts: 95,
      },
    };
    const sataDrive: PcBuildComponentInput = {
      productId: 'ssd-sata',
      name: 'SATA SSD',
      category: 'STORAGE',
      specs: { storageInterface: 'SATA_25', capacityGb: 1000 },
    };
    const ddr5Kit2: PcBuildComponentInput = {
      ...baseRam,
      productId: 'ram-2',
      specs: { ramType: 'DDR5', ramModules: 2, ramCapacityGb: 64 },
    };

    const report = validatePcBuildCompatibility([
      baseCpu,
      am4Board,
      baseRam,
      ddr5Kit2,
      baseGpu,
      itxCase,
      bigAio,
      baseStorage,
      baseStorage,
      sataDrive,
      sataDrive,
    ]);

    const codes = report.blockers.map((b) => b.code);
    expect(report.compatible).toBe(false);
    expect(codes).toContain('CPU_MOTHERBOARD_SOCKET_MISMATCH');
    expect(codes).toContain('RAM_GENERATION_MISMATCH');
    expect(codes).toContain('RAM_SLOTS_EXCEEDED');
    expect(codes).toContain('RAM_MAX_CAPACITY_EXCEEDED');
    expect(codes).toContain('MOTHERBOARD_CASE_FORM_FACTOR_MISMATCH');
    expect(codes).toContain('GPU_LENGTH_EXCEEDS_CASE');
    expect(codes).toContain('COOLER_SOCKET_UNSUPPORTED');
    expect(codes).toContain('COOLER_HEIGHT_EXCEEDS_CASE');
    expect(codes).toContain('RADIATOR_SIZE_UNSUPPORTED');
    expect(codes).toContain('M2_SLOTS_EXCEEDED');
    expect(codes).toContain('SATA_BAYS_EXCEEDED');
    expect(report.warnings.some((w) => w.code === 'COOLER_UNDER_RATED_FOR_CPU')).toBe(true);
  });

  it('blocks underpowered PSU (450W + RTX 4090) and emits tight clearance / headroom / 12VHPWR warnings', () => {
    const rtx4090: PcBuildComponentInput = {
      productId: 'gpu-4090',
      name: 'RTX 4090',
      category: 'GPU',
      specs: {
        tdpWatts: 450,
        gpuLengthMm: 355,
        recommendedPsuWatts: 850,
        requires12Vhpwr: true,
      },
    };
    const psu450: PcBuildComponentInput = {
      productId: 'psu-450',
      name: 'PSU 450W',
      category: 'PSU',
      specs: { psuWattage: 450, has12Vhpwr: false },
    };

    const blocked = validatePcBuildCompatibility([baseCpu, rtx4090, baseCase, psu450]);
    expect(blocked.compatible).toBe(false);
    expect(blocked.blockers.some((b) => b.code === 'PSU_INSUFFICIENT_WATTAGE')).toBe(true);
    expect(blocked.warnings.some((w) => w.code === 'GPU_TIGHT_CLEARANCE')).toBe(true);
    expect(blocked.warnings.some((w) => w.code === 'PSU_REQUIRES_12VHPWR_ADAPTER')).toBe(true);
    expect(blocked.warnings.some((w) => w.code === 'INCOMPLETE_CORE_COMPONENTS')).toBe(true);

    const psu750No12v: PcBuildComponentInput = {
      productId: 'psu-750-legacy',
      name: 'PSU 750W',
      category: 'PSU',
      specs: { psuWattage: 750, has12Vhpwr: false },
    };
    const lowHeadroom = validatePcBuildCompatibility([
      baseCpu,
      baseBoard,
      { ...baseRam, specs: { ramType: 'DDR5' } },
      rtx4090,
      baseCase,
      psu750No12v,
      baseStorage,
    ]);
    expect(lowHeadroom.compatible).toBe(true);
    expect(lowHeadroom.warnings.some((w) => w.code === 'PSU_LOW_HEADROOM')).toBe(true);
  });
});
