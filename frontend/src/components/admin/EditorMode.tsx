import { Braces, List } from 'lucide-react'

type Props = {
  json: boolean
  label: '表格' | '表单'
  onChange: () => void
  disabled?: boolean
}

export function EditorMode({ json, label, onChange, disabled }: Props) {
  return (
    <div role="group" aria-label="编辑方式" className="segmented">
      {[
        { name: label, active: !json, icon: List },
        { name: 'JSON', active: json, icon: Braces },
      ].map(({ name, active, icon: Icon }) => (
        <button
          key={name}
          type="button"
          aria-pressed={active}
          disabled={disabled}
          onClick={() => !active && onChange()}
        >
          <Icon className="hidden size-3.5 sm:block" />
          {name}
        </button>
      ))}
    </div>
  )
}
