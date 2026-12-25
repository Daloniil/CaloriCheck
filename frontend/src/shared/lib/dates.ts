export function formatISODate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayISO(): string {
  return formatISODate(new Date());
}

export function shiftISO(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + deltaDays);
  return formatISODate(dt);
}

export function formatHumanDate(iso: string): string {
  const today = todayISO();
  const yesterday = shiftISO(today, -1);
  const tomorrow = shiftISO(today, 1);

  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const formatted = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
  }).format(dt);

  if (iso === today) return `Сегодня, ${formatted}`;
  if (iso === yesterday) return `Вчера, ${formatted}`;
  if (iso === tomorrow) return `Завтра, ${formatted}`;
  return formatted;
}
