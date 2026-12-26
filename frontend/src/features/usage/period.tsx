export function Period({
  days,
  change,
}: {
  days: string
  change: (value: string) => void
}) {
  return (
    <div role="group" aria-label="统计周期" className="segmented">
      {['1', '7', '30'].map((value) => (
        <button
          key={value}
          aria-pressed={value === days}
          onClick={() => change(value)}
        >
          {value === '1' ? '24 小时' : value + ' 天'}
        </button>
      ))}
    </div>
  )
}
