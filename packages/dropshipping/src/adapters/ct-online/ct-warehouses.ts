export interface CtWarehouseMeta {
  apiCode: string;
  ftpCode: string;
  label: string;
  zipPrefix: number;
}

/**
 * Mapeo completo verificado empíricamente entre claves FTP (productos.json)
 * y códigos de almacén REST API-CONNECT (`POST /pedido`, `GET /existencia/:codigo`).
 */
export const CT_WAREHOUSE_LIST: readonly CtWarehouseMeta[] = [
  { apiCode: '01A', ftpCode: 'HMO', label: 'CT Hermosillo Matriz (01A)', zipPrefix: 83 },
  { apiCode: '02A', ftpCode: 'OBR', label: 'CT Cd. Obregón (02A)', zipPrefix: 85 },
  { apiCode: '03A', ftpCode: 'LMO', label: 'CT Los Mochis (03A)', zipPrefix: 81 },
  { apiCode: '04A', ftpCode: 'CLN', label: 'CT Culiacán (04A)', zipPrefix: 80 },
  { apiCode: '05A', ftpCode: 'DGO', label: 'CT Durango (05A)', zipPrefix: 34 },
  { apiCode: '06A', ftpCode: 'TRN', label: 'CT Torreón (06A)', zipPrefix: 27 },
  { apiCode: '07A', ftpCode: 'CHI', label: 'CT Chihuahua (07A)', zipPrefix: 31 },
  { apiCode: '08A', ftpCode: 'AGS', label: 'CT Aguascalientes (08A)', zipPrefix: 20 },
  { apiCode: '09A', ftpCode: 'QRO', label: 'CT Querétaro (09A)', zipPrefix: 76 },
  { apiCode: '10A', ftpCode: 'SLP', label: 'CT San Luis Potosí (10A)', zipPrefix: 78 },
  { apiCode: '11A', ftpCode: 'LEO', label: 'CT León (11A)', zipPrefix: 37 },
  { apiCode: '13A', ftpCode: 'GDL', label: 'CT Guadalajara (13A)', zipPrefix: 44 },
  { apiCode: '14A', ftpCode: 'MOR', label: 'CT Morelia (14A)', zipPrefix: 58 },
  { apiCode: '15A', ftpCode: 'SLT', label: 'CT Saltillo (15A)', zipPrefix: 25 },
  { apiCode: '16A', ftpCode: 'XLP', label: 'CT Xalapa (16A)', zipPrefix: 91 },
  { apiCode: '17A', ftpCode: 'VER', label: 'CT Veracruz (17A)', zipPrefix: 91 },
  { apiCode: '18A', ftpCode: 'COL', label: 'CT Colima (18A)', zipPrefix: 28 },
  { apiCode: '19A', ftpCode: 'CTZ', label: 'CT Coatzacoalcos (19A)', zipPrefix: 96 },
  { apiCode: '20A', ftpCode: 'TAM', label: 'CT Tampico (20A)', zipPrefix: 89 },
  { apiCode: '21A', ftpCode: 'PUE', label: 'CT Puebla (21A)', zipPrefix: 72 },
  { apiCode: '22A', ftpCode: 'VHA', label: 'CT Villahermosa (22A)', zipPrefix: 86 },
  { apiCode: '23A', ftpCode: 'TXA', label: 'CT Tuxtla Gutiérrez (23A)', zipPrefix: 29 },
  { apiCode: '24A', ftpCode: 'MTY', label: 'CT Monterrey (24A)', zipPrefix: 64 },
  { apiCode: '25A', ftpCode: 'TPC', label: 'CT Tepotzotlán / Tepic (25A)', zipPrefix: 54 },
  { apiCode: '26A', ftpCode: 'MID', label: 'CT Mérida (26A)', zipPrefix: 97 },
  { apiCode: '27A', ftpCode: 'OAX', label: 'CT Oaxaca (27A)', zipPrefix: 68 },
  { apiCode: '28A', ftpCode: 'MAZ', label: 'CT Mazatlán (28A)', zipPrefix: 82 },
  { apiCode: '29A', ftpCode: 'CUE', label: 'CT Cuernavaca (29A)', zipPrefix: 62 },
  { apiCode: '30A', ftpCode: 'TOL', label: 'CT Toluca (30A)', zipPrefix: 50 },
  { apiCode: '31A', ftpCode: 'PAC', label: 'CT Pachuca (31A)', zipPrefix: 42 },
  { apiCode: '33A', ftpCode: 'CUN', label: 'CT Cancún (33A)', zipPrefix: 77 },
  { apiCode: '34A', ftpCode: 'DFP', label: 'CT CDMX Poniente (34A)', zipPrefix: 1 },
  { apiCode: '35A', ftpCode: 'DFA', label: 'CT CDMX Azcapotzalco (35A)', zipPrefix: 2 },
  { apiCode: '38A', ftpCode: 'ZAC', label: 'CT Zacatecas (38A)', zipPrefix: 98 },
  { apiCode: '40A', ftpCode: 'DFT', label: 'CT CDMX Tlalnepantla (40A)', zipPrefix: 54 },
  { apiCode: '41A', ftpCode: 'ACA', label: 'CT Acapulco (41A)', zipPrefix: 39 },
  { apiCode: '42A', ftpCode: 'IRA', label: 'CT Irapuato (42A)', zipPrefix: 36 },
  { apiCode: '43A', ftpCode: 'DFC', label: 'CT CDMX Centro (43A)', zipPrefix: 6 },
  { apiCode: '45A', ftpCode: 'TXL', label: 'CT Tlaxcala (45A)', zipPrefix: 90 },
  { apiCode: '46A', ftpCode: 'CAM', label: 'CT Campeche (46A)', zipPrefix: 24 },
  { apiCode: '47A', ftpCode: 'ACX', label: 'CT Sucursal ACX (47A)', zipPrefix: 5 },
  { apiCode: '48A', ftpCode: 'URP', label: 'CT Uruapan (48A)', zipPrefix: 60 },
  { apiCode: '49A', ftpCode: 'CDV', label: 'CT Cd. Victoria (49A)', zipPrefix: 87 },
  { apiCode: '51A', ftpCode: 'CEL', label: 'CT Celaya (51A)', zipPrefix: 38 },
  { apiCode: '53A', ftpCode: 'CMT', label: 'CT CEDIS México (53A)', zipPrefix: 55 },
  { apiCode: 'D2A', ftpCode: 'D2A', label: 'CT Distribución Central (D2A)', zipPrefix: 55 },
];

const BY_FTP_CODE = new Map<string, CtWarehouseMeta>(
  CT_WAREHOUSE_LIST.map((entry) => [entry.ftpCode.toUpperCase(), entry]),
);

const BY_API_CODE = new Map<string, CtWarehouseMeta>(
  CT_WAREHOUSE_LIST.map((entry) => [entry.apiCode.toUpperCase(), entry]),
);

export function mapFtpWarehouseCodeToApi(ftpOrApiCode: string): string {
  const upper = ftpOrApiCode.trim().toUpperCase();
  return BY_FTP_CODE.get(upper)?.apiCode ?? upper;
}

export function getCtWarehouseMeta(apiOrFtpCode: string): CtWarehouseMeta | undefined {
  const upper = apiOrFtpCode.trim().toUpperCase();
  return BY_API_CODE.get(upper) ?? BY_FTP_CODE.get(upper);
}

export function getCtWarehouseLabel(apiOrFtpCode: string): string {
  const meta = getCtWarehouseMeta(apiOrFtpCode);
  return meta ? meta.label : `CT Internacional (${apiOrFtpCode})`;
}
