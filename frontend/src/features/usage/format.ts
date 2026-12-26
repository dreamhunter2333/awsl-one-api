const dollars = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
})
export function cost(value: number) {
  if (value > 0 && value < 1) return '<$0.000001'
  return '$' + dollars.format(value / 1e6)
}
export const count = (value: number) => value.toLocaleString('en-US')
export const usageLink = (params: Record<string, string>) =>
  '/usage?' + new URLSearchParams(params)
