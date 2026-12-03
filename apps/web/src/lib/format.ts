import { CurrencyISO, MoneyCents } from './contracts';

const MXN_FORMATTER = new Intl.NumberFormat('es-MX', {
  style: 'currency',
  currency: 'MXN',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const USD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatMoneyCents(amountCents: MoneyCents | number, currency: CurrencyISO = 'MXN'): string {
  const majorUnits = amountCents / 100;
  return currency === 'USD'
    ? `${USD_FORMATTER.format(majorUnits)} USD`
    : `${MXN_FORMATTER.format(majorUnits)} MXN`;
}

export function formatDateTimeMx(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'America/Mexico_City',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
