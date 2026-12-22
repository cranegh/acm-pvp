// SPDX-License-Identifier: GPL-3.0-only
// The service layer exchanges Unix seconds. Convert only at the Date boundary.
export function fromUnixSeconds(seconds: number): Date {
  return new Date(seconds * 1000)
}

const pad = (value: number) => String(value).padStart(2, '0')

export function localDateTimeInput(seconds: number): string {
  const date = fromUnixSeconds(seconds)
  if (!Number.isFinite(date.getTime())) return ''
  const day = [String(date.getFullYear()).padStart(4, '0'), pad(date.getMonth() + 1), pad(date.getDate())]
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad)
  return `${day.join('-')}T${time.join(':')}`
}

export function parseLocalDateTime(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null
  // datetime-local may omit zero seconds. Round-trip to reject normalized dates
  // such as February 30 or a skipped local time during a DST transition.
  const normalized = value.length === 16 ? value + ':00' : value
  const seconds = new Date(normalized).getTime() / 1000
  return localDateTimeInput(seconds) === normalized ? seconds : null
}

export function formatLocalDateTime(seconds: number): string {
  return localDateTimeInput(seconds).replace('T', ' ') || '—'
}
