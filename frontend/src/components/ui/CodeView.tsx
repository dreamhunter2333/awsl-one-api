function highlight(line: string) {
  return line
    .split(/("(?:[^"\\]|\\.)*"|\b(?:true|false|null|\d+\.?\d*)\b)/g)
    .map((word, i, parts) => {
      if (i % 2 === 0) return word
      const color = word.startsWith('"')
        ? parts[i + 1]?.startsWith(':')
          ? 'text-code-key'
          : 'text-code-string'
        : 'text-code-number'
      return (
        <span className={color} key={i}>
          {word}
        </span>
      )
    })
}
export function CodeView({
  text,
  raw = false,
}: {
  text: string
  raw?: boolean
}) {
  const plain = raw || text.length > 32768
  return (
    <pre className="code-view min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-all text-[13px] leading-6 text-foreground">
      {plain
        ? text
        : text.split('\n').map((line, i, lines) => (
            <span className="code-line" key={i}>
              {highlight(line)}
              {i < lines.length - 1 ? '\n' : ''}
            </span>
          ))}
    </pre>
  )
}
