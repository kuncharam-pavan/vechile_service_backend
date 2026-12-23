/** Formatting helpers for customer-facing notification text. */

export function formatMoney(amount: number, currency = 'INR'): string {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function formatDateTime(d: Date): string {
  return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatDate(d: Date): string {
  return d.toLocaleDateString('en-IN', { dateStyle: 'medium' });
}

export function vehicleLabel(v: { brand: string; model: string; registrationNumber: string }): string {
  return `${v.brand} ${v.model} (${v.registrationNumber})`;
}
