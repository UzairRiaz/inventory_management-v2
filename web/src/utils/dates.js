const pad = (number) => String(number).padStart(2, '0');

/** Date object or ISO string to the local value of a datetime-local input. */
export function toDateTimeInput(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  return `${toDateInput(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Date object or ISO string to the local value of a date input. */
export function toDateInput(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local start and end of the chosen days as exact times for the API. */
export function dayRange(from, to) {
  return {
    from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
  };
}
