import crypto from 'node:crypto';
import {
  calculateSafeRetailPrice,
  convertUsdCentsToMxn,
  fromDecimalToCents,
  toMoneyCents,
} from '../../contracts/index.js';
import type { CurrencyISO, MoneyCents } from '../../contracts/types.js';
import type { DropshippingBusinessConfig } from '../../ports/runtime-ports.js';
import type { CtFtpProduct } from './ct-ftp-catalog.client.js';
import { getCtWarehouseLabel, mapFtpWarehouseCodeToApi } from './ct-warehouses.js';

export type StoreProductCategory =
  | 'CPU'
  | 'MOTHERBOARD'
  | 'RAM'
  | 'GPU'
  | 'STORAGE'
  | 'PSU'
  | 'CASE'
  | 'COOLER'
  | 'MONITOR'
  | 'LAPTOP'
  | 'PERIPHERAL'
  | 'SERVICE';

export type NormalizedFormFactor = 'E_ATX' | 'ATX' | 'MICRO_ATX' | 'MINI_ITX';
export type NormalizedRamGen = 'DDR4' | 'DDR5';
export type NormalizedStorageInterface =
  | 'NVME_GEN5'
  | 'NVME_GEN4'
  | 'NVME_GEN3'
  | 'SATA_25'
  | 'SATA_35';

export interface MappedCtSpecs {
  socket?: string | undefined;
  chipset?: string | undefined;
  formFactor?: NormalizedFormFactor | undefined;
  supportedFormFactors?: NormalizedFormFactor[] | undefined;
  ramType?: NormalizedRamGen | undefined;
  ramSlots?: number | undefined;
  ramModules?: number | undefined;
  ramCapacityGb?: number | undefined;
  maxRamCapacityGb?: number | undefined;
  ramSpeedMhz?: number | undefined;
  tdpWatts?: number | undefined;
  gpuLengthMm?: number | undefined;
  recommendedPsuWatts?: number | undefined;
  psuWattage?: number | undefined;
  psuEfficiency?: string | undefined;
  maxGpuLengthMm?: number | undefined;
  maxCoolerHeightMm?: number | undefined;
  coolerHeightMm?: number | undefined;
  coolerTdpRatingWatts?: number | undefined;
  supportedSockets?: string[] | undefined;
  storageInterface?: NormalizedStorageInterface | undefined;
  capacityGb?: number | undefined;
  isLaptopRam?: boolean | undefined;
  isCaseFanOnly?: boolean | undefined;
  isExternalStorage?: boolean | undefined;
  gpuChipset?: string | undefined;
  vramGb?: number | undefined;
  ctSku?: string | undefined;
  ctCategory?: string | undefined;
  ctSubcategory?: string | undefined;
}

export interface MappedCtWarehouseOffer {
  offerId: string;
  supplierId: string;
  supplierCode: 'CT_INTERNACIONAL';
  supplierName: string;
  warehouseCode: string;
  warehouseLabel: string;
  supplierSku: string;
  costCents: MoneyCents;
  currency: 'MXN';
  stockRaw: number;
  safetyBuffer: number;
  availableStock: number;
  estimatedShippingCents: MoneyCents;
  etaDays: number;
  isCircuitOpen: false;
  isKillSwitched: false;
  updatedAt: string;
}

export interface MappedCtCatalogProduct {
  id: string;
  slug: string;
  mpn: string;
  ctSku: string;
  ean: string | null;
  upc: string | null;
  satCode: string;
  name: string;
  brand: string;
  category: StoreProductCategory;
  ctCategory: string;
  ctSubcategory: string;
  shortDescription: string;
  descriptionSafe: string;
  imageUrl: string | null;
  specs: MappedCtSpecs;
  tdpWatts: number;
  localStockOnHand: 0;
  localStockReserved: 0;
  localAvailableQty: 0;
  dropshipAvailableQty: number;
  rawStockTotal: number;
  safetyBuffer: number;
  rawCostDecimal: number;
  originalCurrency: CurrencyISO;
  exchangeRateUsed: number;
  supplierCostCentsMxn: MoneyCents;
  floorPriceCents: MoneyCents;
  retailPriceCents: MoneyCents;
  currency: 'MXN';
  isSellable: boolean;
  availabilityStatus: 'IN_STOCK_DROPSHIP' | 'OUT_OF_STOCK';
  bestFulfillmentSource: 'DROPSHIP' | 'UNAVAILABLE';
  preferredWarehouseCode: string;
  warrantyMonths: number;
  weightKg: number;
  offers: MappedCtWarehouseOffer[];
  updatedAt: string;
}

export function deterministicCtUuid(seedKey: string): string {
  const hash = crypto.createHash('sha256').update(`pc-tienda:ct:${seedKey}`).digest();
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x40;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function slugifySegment(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function mapCtTaxonomyToCategory(category: string, subcategory: string): StoreProductCategory {
  const cat = category.trim().toLowerCase();
  const sub = subcategory.trim().toLowerCase();

  if (sub === 'microprocesadores') return 'CPU';
  if (sub === 'motherboards' || sub === 'motherboards gaming') return 'MOTHERBOARD';
  if (sub === 'memorias ram' || sub === 'memorias ram gaming') return 'RAM';
  if (sub === 'tarjetas de video' || sub === 'tarjetas de video gaming') return 'GPU';
  if (cat === 'almacenamiento' && (sub === 'ssd' || sub === 'discos duros')) return 'STORAGE';
  if (sub === 'fuentes de poder' || sub === 'fuentes de poder gaming') return 'PSU';
  if (sub === 'gabinetes para computadoras' || sub === 'gabinetes gaming') return 'CASE';
  if (sub === 'enfriamiento y ventilación' || sub === 'enfriamiento gaming') return 'COOLER';
  if (sub === 'monitores' || sub === 'monitores gaming') return 'MONITOR';
  if (sub === 'laptops' || sub === 'laptops gaming') return 'LAPTOP';
  return 'PERIPHERAL';
}

function findSpecValue(
  specs: ReadonlyArray<{ tipo: string; valor: string }>,
  patterns: RegExp[],
): string | undefined {
  for (const pat of patterns) {
    const hit = specs.find((s) => pat.test(s.tipo));
    if (hit && hit.valor.trim()) {
      return hit.valor.trim();
    }
  }
  return undefined;
}

function normalizeSocket(raw: string | undefined, fallbackText: string): string | undefined {
  const source = `${raw ?? ''} ${fallbackText}`.toUpperCase();
  if (/\bAM5\b/.test(source)) return 'AM5';
  if (/\bAM4\b/.test(source)) return 'AM4';
  if (/\bLGA\s*1851\b|FCLGA1851/.test(source)) return 'LGA1851';
  if (/\bLGA\s*1700\b|FCLGA1700/.test(source)) return 'LGA1700';
  if (/\bLGA\s*1200\b/.test(source)) return 'LGA1200';
  if (/\bLGA\s*1151\b/.test(source)) return 'LGA1151';
  if (/\bAM3\+?\b/.test(source)) return 'AM3+';
  if (/\bTR4\b|STRX4|STR5/.test(source)) return 'sTR5';
  return raw ? raw.replace(/^(zócalo|zocalo|socket)\s+/i, '').trim().toUpperCase() : undefined;
}

function normalizeRamGen(raw: string | undefined, fallbackText: string): NormalizedRamGen | undefined {
  const source = `${raw ?? ''} ${fallbackText}`.toUpperCase();
  if (source.includes('DDR5')) return 'DDR5';
  if (source.includes('DDR4')) return 'DDR4';
  return undefined;
}

function parseIntFromText(text: string | undefined, regex: RegExp): number | undefined {
  if (!text) return undefined;
  const match = regex.exec(text);
  if (!match) return undefined;
  const num = Number.parseInt(match[1] ?? '', 10);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function normalizeMotherboardFormFactor(
  raw: string | undefined,
  fallbackText: string,
): NormalizedFormFactor | undefined {
  const source = `${raw ?? ''} ${fallbackText}`.toUpperCase();
  if (/E-ATX|EATX|EXTENDED\s*ATX/.test(source)) return 'E_ATX';
  if (/MICRO[\s-]*ATX|M-ATX|MATX/.test(source)) return 'MICRO_ATX';
  if (/MINI[\s-]*ITX|ITX/.test(source)) return 'MINI_ITX';
  if (/\bATX\b/.test(source)) return 'ATX';
  return undefined;
}

function parseCaseSupportedFormFactors(
  rawSupported: string | undefined,
  rawCaseForm: string | undefined,
  fallbackText: string,
): NormalizedFormFactor[] {
  const source = `${rawSupported ?? ''} ${rawCaseForm ?? ''} ${fallbackText}`.toUpperCase();
  const found = new Set<NormalizedFormFactor>();

  if (/E-ATX|EATX|FULL\s*ATX/.test(source)) {
    found.add('E_ATX');
    found.add('ATX');
    found.add('MICRO_ATX');
    found.add('MINI_ITX');
  }
  if (/(^|[^A-Z-])ATX\b|FULL\s*TOWER|MID[\s-]*TOWER|MEDIA\s*TORRE|TORRE/.test(source)) {
    found.add('ATX');
    found.add('MICRO_ATX');
    found.add('MINI_ITX');
  }
  if (/MICRO[\s-]*ATX|M-ATX|MATX|MICRO-TOWER/.test(source)) {
    found.add('MICRO_ATX');
    found.add('MINI_ITX');
  }
  if (/MINI[\s-]*ITX|ITX/.test(source)) {
    found.add('MINI_ITX');
  }
  if (found.size === 0) {
    return ['ATX', 'MICRO_ATX', 'MINI_ITX'];
  }
  return Array.from(found);
}

function estimateCpuTdpWatts(rawTdp: string | undefined, nombre: string): number {
  const parsed = parseIntFromText(rawTdp, /(\d+)\s*W/i);
  if (parsed) return parsed;
  const upper = nombre.toUpperCase();
  if (/\b(RYZEN\s*9|CORE\s*I9|I9-\d+|ULTRA\s*9)\b/.test(upper)) return 170;
  if (/\b(RYZEN\s*7|CORE\s*I7|I7-\d+|ULTRA\s*7)\b/.test(upper)) return 120;
  if (/\b(RYZEN\s*5|CORE\s*I5|I5-\d+|ULTRA\s*5)\b/.test(upper)) return 88;
  return 65;
}

function estimateGpuPower(chipsetRaw: string | undefined, nombre: string): {
  tdpWatts: number;
  recommendedPsuWatts: number;
} {
  const s = `${chipsetRaw ?? ''} ${nombre}`.toUpperCase();
  if (/RTX\s*5090|RTX\s*4090/.test(s)) return { tdpWatts: 450, recommendedPsuWatts: 1000 };
  if (/RTX\s*5080|RTX\s*4080|RX\s*7900\s*XT/.test(s)) return { tdpWatts: 320, recommendedPsuWatts: 850 };
  if (/RTX\s*5070\s*TI|RTX\s*4070\s*TI|RX\s*9070\s*XT|RX\s*7800/.test(s)) {
    return { tdpWatts: 285, recommendedPsuWatts: 750 };
  }
  if (/RTX\s*5070|RTX\s*4070|RX\s*9070|RX\s*7700/.test(s)) return { tdpWatts: 250, recommendedPsuWatts: 650 };
  if (/RTX\s*5060|RTX\s*4060|RTX\s*3060|RX\s*7600|RX\s*6600/.test(s)) {
    return { tdpWatts: 170, recommendedPsuWatts: 550 };
  }
  if (/RTX\s*3050|GTX\s*1650/.test(s)) return { tdpWatts: 130, recommendedPsuWatts: 450 };
  if (/GT\s*1030|GT\s*730|GT\s*710/.test(s)) return { tdpWatts: 35, recommendedPsuWatts: 350 };
  return { tdpWatts: 180, recommendedPsuWatts: 550 };
}

function extractChipset(nombre: string): string | undefined {
  const m = /\b(X870E?|B850|B840|X670E?|B650E?|A620|X570|B550|A520|B450|Z890|B860|H810|Z790|B760|H670|H610|Z690|B660|B560|H510)(?=[A-Z0-9\-+\s]|$)/i.exec(
    nombre,
  );
  return m?.[1]?.toUpperCase();
}

function inferMotherboardMetadataFromChipset(
  chipset: string | undefined,
  nombre: string,
): {
  socket?: string;
  ramType?: NormalizedRamGen;
  formFactor?: NormalizedFormFactor;
} {
  const inferred: {
    socket?: string;
    ramType?: NormalizedRamGen;
    formFactor?: NormalizedFormFactor;
  } = {};
  const c = (chipset ?? '').toUpperCase();
  if (/^(X870E?|B850|B840|X670E?|B650E?|A620)$/.test(c)) {
    inferred.socket = 'AM5';
    inferred.ramType = 'DDR5';
  } else if (/^(X570|B550|A520|B450)$/.test(c)) {
    inferred.socket = 'AM4';
    inferred.ramType = 'DDR4';
  } else if (/^(Z890|B860|H810)$/.test(c)) {
    inferred.socket = 'LGA1851';
    inferred.ramType = 'DDR5';
  } else if (/^(Z790|B760|H670|H610|Z690|B660)$/.test(c)) {
    inferred.socket = 'LGA1700';
  }

  if (/\b[ABXHZ]\d{3}M(?=[A-Z0-9\-\s]|$)/i.test(nombre)) {
    inferred.formFactor = 'MICRO_ATX';
  }
  return inferred;
}

function parseCapacityGb(raw: string | undefined, nombre: string): number | undefined {
  const source = `${raw ?? ''} ${nombre}`;
  const tbMatch = /(\d+(?:\.\d+)?)\s*TB\b/i.exec(source);
  if (tbMatch) {
    const val = Number.parseFloat(tbMatch[1] ?? '');
    if (Number.isFinite(val) && val > 0) return Math.round(val * 1000);
  }
  const gbMatch = /(\d+)\s*GB\b/i.exec(source);
  if (gbMatch) {
    const val = Number.parseInt(gbMatch[1] ?? '', 10);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return undefined;
}

function extractSpecs(raw: CtFtpProduct, category: StoreProductCategory): {
  specs: MappedCtSpecs;
  tdpWatts: number;
} {
  const s = raw.especificaciones;
  const fullText = `${raw.nombre} ${raw.descripcion_corta}`;
  const specs: MappedCtSpecs = {
    ctSku: raw.clave,
    ctCategory: raw.categoria,
    ctSubcategory: raw.subcategoria,
  };
  let tdpWatts = 0;

  if (category === 'CPU') {
    specs.socket = normalizeSocket(
      findSpecValue(s, [/socket/i]),
      fullText,
    );
    tdpWatts = estimateCpuTdpWatts(findSpecValue(s, [/tdp|potencia térmica/i]), raw.nombre);
    specs.tdpWatts = tdpWatts;
  } else if (category === 'MOTHERBOARD') {
    const chipset = extractChipset(raw.nombre);
    const inferred = inferMotherboardMetadataFromChipset(chipset, raw.nombre);
    specs.chipset = chipset;
    specs.socket = normalizeSocket(findSpecValue(s, [/socket/i]), fullText) ?? inferred.socket;
    specs.ramType =
      normalizeRamGen(findSpecValue(s, [/tipos de memoria compatibles/i]), fullText) ??
      inferred.ramType;
    specs.formFactor =
      inferred.formFactor ??
      normalizeMotherboardFormFactor(
        findSpecValue(s, [/tarjeta madre, factor de forma/i, /factor de forma/i]),
        fullText,
      );
    specs.maxRamCapacityGb = parseIntFromText(
      findSpecValue(s, [/memoria interna máxima/i]),
      /(\d+)\s*GB/i,
    );
  } else if (category === 'RAM') {
    const memTypeRaw = findSpecValue(s, [/tipo de memoria interna/i]);
    specs.ramType = normalizeRamGen(memTypeRaw, fullText);
    const factorMem = findSpecValue(s, [/forma de factor de memoria/i]);
    const compPara = findSpecValue(s, [/componente para/i]);
    const ramCombined = `${memTypeRaw ?? ''} ${factorMem ?? ''} ${compPara ?? ''} ${raw.nombre} ${raw.numParte}`;
    specs.isLaptopRam =
      /SO-?DIMM|SODIMM|RDIMM|LRDIMM|XFUSION|PROPIETARIA|PORT[ÁA]TIL|LAPTOP|SERVIDOR|204-?PIN|260-?PIN|262-?PIN|DDR3|(?:KCP\d+[A-Z]*SD|A[DX][45]S\d+)/i.test(
        ramCombined,
      );
    specs.ramCapacityGb = parseCapacityGb(
      findSpecValue(s, [/^memoria interna$/i]),
      raw.nombre,
    );
    const kitMatch = /(\d+)\s*[xX]\s*\d+\s*GB/i.exec(raw.nombre);
    specs.ramModules = kitMatch ? Number.parseInt(kitMatch[1] ?? '1', 10) : 1;
    specs.ramSpeedMhz = parseIntFromText(
      findSpecValue(s, [/velocidad de memoria/i]),
      /(\d+)\s*MHz/i,
    );
  } else if (category === 'GPU') {
    const gpuChipset = findSpecValue(s, [/procesador gráfico/i]);
    specs.gpuChipset = gpuChipset;
    specs.vramGb = parseIntFromText(
      findSpecValue(s, [/memoria del adaptador/i]),
      /(\d+)\s*GB/i,
    );
    const pwr = estimateGpuPower(gpuChipset, raw.nombre);
    tdpWatts = pwr.tdpWatts;
    specs.tdpWatts = pwr.tdpWatts;
    specs.recommendedPsuWatts = pwr.recommendedPsuWatts;
  } else if (category === 'STORAGE') {
    const ifaceRaw = findSpecValue(s, [/interfaces de disco/i, /interfaz del disco duro/i]) ?? '';
    const storageText = `${ifaceRaw} ${raw.nombre} ${raw.descripcion_corta}`;
    specs.isExternalStorage = /USB\s*3|EXTERNO|PORT[ÁA]TIL/i.test(storageText);
    if (/PCI\s*EXPRESS\s*5|PCIE\s*5|GEN\s*5/i.test(storageText)) {
      specs.storageInterface = 'NVME_GEN5';
    } else if (/PCI\s*EXPRESS\s*4|PCIE\s*4|GEN\s*4/i.test(storageText)) {
      specs.storageInterface = 'NVME_GEN4';
    } else if (/PCI\s*EXPRESS|NVME|M\.2/i.test(storageText)) {
      specs.storageInterface = 'NVME_GEN3';
    } else if (/3\.5/i.test(`${findSpecValue(s, [/tamaño de disco duro/i]) ?? ''} ${raw.nombre}`)) {
      specs.storageInterface = 'SATA_35';
    } else {
      specs.storageInterface = 'SATA_25';
    }
    specs.capacityGb = parseCapacityGb(
      findSpecValue(s, [/capacidad/i]),
      raw.nombre,
    );
  } else if (category === 'PSU') {
    specs.psuWattage =
      parseIntFromText(findSpecValue(s, [/potencia nominal|potencia de salida/i]), /(\d+)\s*W/i) ??
      parseIntFromText(raw.nombre, /\b(\d{3,4})\s*W\b/i);
    if (/80\s*\+?\s*GOLD/i.test(fullText)) specs.psuEfficiency = '80+ Gold';
    else if (/80\s*\+?\s*PLATINUM/i.test(fullText)) specs.psuEfficiency = '80+ Platinum';
    else if (/80\s*\+?\s*BRONZE/i.test(fullText)) specs.psuEfficiency = '80+ Bronze';
    else if (/80\s*\+?\s*WHITE|80\s*PLUS/i.test(fullText)) specs.psuEfficiency = '80+';
  } else if (category === 'CASE') {
    specs.supportedFormFactors = parseCaseSupportedFormFactors(
      findSpecValue(s, [/formas de factor de tarjeta madre/i]),
      findSpecValue(s, [/factor de forma/i]),
      fullText,
    );
    const bundledPsu = parseIntFromText(
      findSpecValue(s, [/fuente de alimentación/i]),
      /(\d+)\s*W/i,
    );
    if (bundledPsu) specs.psuWattage = bundledPsu;
  } else if (category === 'COOLER') {
    const tipoCooler = findSpecValue(s, [/^tipo$/i]) ?? '';
    const fanDiameter = findSpecValue(s, [/diámetro de ventilador/i]);
    const explicitCpuCoolerKeywords =
      /disipador|refrigeraci[oó]n|l[ií]quid|aio|240|360|tower|cryo|hyper\s*212|ak400|ag400|lt\d{3}|lp\d{3}/i.test(
        `${tipoCooler} ${raw.nombre}`,
      );
    const looksLikeCaseFan =
      /ventilador|vento\s*\d+|fan\b/i.test(`${tipoCooler} ${raw.nombre}`) ||
      (Boolean(fanDiameter) && !explicitCpuCoolerKeywords);
    const isRealCpuCooler =
      (explicitCpuCoolerKeywords || /enfriamiento/i.test(raw.nombre)) &&
      !looksLikeCaseFan &&
      !/gabinete|notebook|laptop/i.test(raw.nombre);
    specs.isCaseFanOnly = !isRealCpuCooler;
    if (isRealCpuCooler) {
      const explicitSocket = normalizeSocket(findSpecValue(s, [/socket/i]), raw.nombre);
      specs.supportedSockets = explicitSocket
        ? [explicitSocket]
        : ['AM4', 'AM5', 'LGA1700', 'LGA1851'];
    }
  }

  return { specs, tdpWatts };
}

function resolveEffectiveCtPromoDecimal(raw: CtFtpProduct, nowMs: number): number {
  let effective = raw.precio;
  for (const promo of raw.promociones) {
    const startMs = promo.vigencia?.inicio ? Date.parse(promo.vigencia.inicio) : NaN;
    const endMs = promo.vigencia?.fin ? Date.parse(promo.vigencia.fin) : NaN;
    const active =
      Number.isFinite(startMs) && Number.isFinite(endMs)
        ? nowMs >= startMs && nowMs <= endMs
        : true;
    if (!active) continue;

    if (promo.tipo.toLowerCase().includes('porc')) {
      if (promo.promocion > 0 && promo.promocion < 100) {
        const discounted = raw.precio * (1 - promo.promocion / 100);
        if (discounted < effective) effective = discounted;
      }
    } else if (promo.promocion > 0 && promo.promocion < effective) {
      effective = promo.promocion;
    }
  }
  return effective;
}

function buildSafeSlug(brand: string, ctSku: string, usedSlugs: Set<string>): string {
  const base = slugifySegment(`${brand}-${ctSku}`) || slugifySegment(ctSku) || 'ct-item';
  let candidate = base;
  let counter = 2;
  while (usedSlugs.has(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  usedSlugs.add(candidate);
  return candidate;
}

export function mapCtFtpCatalogProducts(
  rawProducts: readonly CtFtpProduct[],
  options: {
    config: DropshippingBusinessConfig;
    exchangeRateUsdMxn?: number | undefined;
    nowIso?: string | undefined;
  },
): MappedCtCatalogProduct[] {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const preferredWh = options.config.preferredCtWarehouse.toUpperCase();
  const observedMaxRate = rawProducts.reduce(
    (max, item) => (item.moneda === 'USD' && item.tipoCambio > max ? item.tipoCambio : max),
    19.82,
  );
  const liveUsdMxnRate = options.exchangeRateUsdMxn ?? observedMaxRate;

  const usedSlugs = new Set<string>();
  const usedBrandMpn = new Set<string>();
  const mappedList: MappedCtCatalogProduct[] = [];
  const sortedRawProducts = [...rawProducts].sort((a, b) => a.clave.localeCompare(b.clave));

  for (const raw of sortedRawProducts) {
    if (raw.activo === 0 || raw.precio <= 0) {
      continue;
    }

    const category = mapCtTaxonomyToCategory(raw.categoria, raw.subcategoria);
    const isHighRisk = ['GPU', 'MOTHERBOARD', 'CPU', 'LAPTOP'].includes(category);
    const safetyBuffer = isHighRisk
      ? options.config.highRiskStockBuffer
      : options.config.defaultStockBuffer;

    const currency: CurrencyISO = raw.moneda === 'USD' ? 'USD' : 'MXN';
    const effectiveCostDecimal = resolveEffectiveCtPromoDecimal(raw, nowMs);
    const rawCostCents = fromDecimalToCents(effectiveCostDecimal, currency);
    const itemRate = currency === 'USD' ? liveUsdMxnRate : 1;
    const supplierCostCentsMxn =
      currency === 'USD'
        ? convertUsdCentsToMxn(rawCostCents, itemRate, options.config.fxSpreadBps)
        : rawCostCents;

    const estimatedShippingCents = toMoneyCents(14900, 'MXN');
    const pricing = calculateSafeRetailPrice({
      supplierCostCents: supplierCostCentsMxn,
      estimatedShippingCents,
      paymentFeeBps: options.config.paymentFeeBps,
      paymentFixedFeeCents: options.config.paymentFixedFeeCents,
      taxBps: options.config.taxBps,
      rmaReserveBps: options.config.rmaReserveBps,
      targetMarginBps: options.config.targetMarginBps,
      minMarginBps: options.config.minMarginBps,
    });

    const apiStockEntries = Object.entries(raw.existencia)
      .map(([whKey, qty]) => ({
        warehouseCode: mapFtpWarehouseCodeToApi(whKey),
        stockRaw: Math.max(0, Math.floor(qty)),
      }))
      .filter((w) => w.stockRaw > 0)
      .sort((a, b) => {
        if (a.warehouseCode === preferredWh && b.warehouseCode !== preferredWh) return -1;
        if (b.warehouseCode === preferredWh && a.warehouseCode !== preferredWh) return 1;
        return b.stockRaw - a.stockRaw;
      });

    const rawStockTotal = apiStockEntries.reduce((sum, entry) => sum + entry.stockRaw, 0);
    const bestWh = apiStockEntries[0];
    const preferredWarehouseCode = bestWh?.warehouseCode ?? preferredWh;

    const offers: MappedCtWarehouseOffer[] = apiStockEntries.map((wh) => ({
      offerId: `ct_offer_${raw.clave}_${wh.warehouseCode}`,
      supplierId: 'ct-online',
      supplierCode: 'CT_INTERNACIONAL',
      supplierName: 'CT Internacional',
      warehouseCode: wh.warehouseCode,
      warehouseLabel: getCtWarehouseLabel(wh.warehouseCode),
      supplierSku: raw.clave,
      costCents: supplierCostCentsMxn,
      currency: 'MXN',
      stockRaw: wh.stockRaw,
      safetyBuffer,
      availableStock: Math.max(0, wh.stockRaw - safetyBuffer),
      estimatedShippingCents,
      etaDays: wh.warehouseCode === preferredWh ? 1 : 2,
      isCircuitOpen: false,
      isKillSwitched: false,
      updatedAt: nowIso,
    }));

    const dropshipAvailableQty = offers.reduce((sum, of) => sum + of.availableStock, 0);
    const isSellable = pricing.isSellable && dropshipAvailableQty > 0;
    const brand = raw.marca.trim() || 'GENÉRICO';

    const baseMpn = raw.numParte.trim() || raw.clave.trim();
    const brandMpnKey = `${brand.toUpperCase()}::${baseMpn.toUpperCase()}`;
    const mpn = usedBrandMpn.has(brandMpnKey) ? `${baseMpn}-${raw.clave.trim()}` : baseMpn;
    usedBrandMpn.add(`${brand.toUpperCase()}::${mpn.toUpperCase()}`);

    const { specs, tdpWatts } = extractSpecs(raw, category);
    const safeImageUrl =
      raw.imagen && raw.imagen.startsWith('https://') ? raw.imagen : null;

    mappedList.push({
      id: deterministicCtUuid(`sku:${raw.clave}`),
      slug: buildSafeSlug(brand, raw.clave, usedSlugs),
      mpn,
      ctSku: raw.clave,
      ean: raw.ean.length >= 8 ? raw.ean : null,
      upc: raw.upc.length >= 8 ? raw.upc : null,
      satCode: '43211500',
      name: raw.nombre.trim(),
      brand,
      category,
      ctCategory: raw.categoria,
      ctSubcategory: raw.subcategoria,
      shortDescription: raw.descripcion_corta || `${raw.marca} ${raw.modelo || raw.clave}`.trim(),
      descriptionSafe: raw.descripcion_corta || `${raw.nombre} — Catálogo oficial CT Internacional.`,
      imageUrl: safeImageUrl,
      specs,
      tdpWatts,
      localStockOnHand: 0,
      localStockReserved: 0,
      localAvailableQty: 0,
      dropshipAvailableQty,
      rawStockTotal,
      safetyBuffer,
      rawCostDecimal: effectiveCostDecimal,
      originalCurrency: currency,
      exchangeRateUsed: itemRate,
      supplierCostCentsMxn,
      floorPriceCents: pricing.floorPriceCents,
      retailPriceCents: pricing.recommendedRetailCents,
      currency: 'MXN',
      isSellable,
      availabilityStatus: isSellable ? 'IN_STOCK_DROPSHIP' : 'OUT_OF_STOCK',
      bestFulfillmentSource: isSellable ? 'DROPSHIP' : 'UNAVAILABLE',
      preferredWarehouseCode,
      warrantyMonths: 12,
      weightKg: 0.5,
      offers,
      updatedAt: nowIso,
    });
  }

  return mappedList;
}
