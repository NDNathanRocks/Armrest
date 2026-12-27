import { Icon } from "./Icon";

export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group relative flex h-11 w-14 flex-none items-center disabled:opacity-45"
    >
      <span aria-hidden className={`h-8 w-14 rounded-full transition-colors duration-150 ${checked ? "bg-accent" : "well"}`} />
      <span
        aria-hidden
        className={`absolute left-1 flex size-6 items-center justify-center rounded-full shadow-key transition-transform duration-200 ease-out ${checked ? "translate-x-6 bg-ink text-accent" : "bg-key text-transparent ring-1 ring-muted"}`}
      >
        <Icon name="check" size={14} />
      </span>
    </button>
  );
}
