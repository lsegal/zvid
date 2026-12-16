// The text box a control's readout turns into to type a value: focused with
// its text selected, it commits on Enter or blur and cancels on Escape.
export function ValueEditorInput({
  className,
  label,
  value,
  onChange,
  onClose,
}: {
  className: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  // Closes the editor, applying the typed value when `commit` is true.
  onClose: (commit: boolean) => void;
}) {
  return (
    <input
      aria-label={label}
      className={className}
      inputMode="decimal"
      // biome-ignore lint/a11y/noAutofocus: the editor opens on an explicit request to type a value
      autoFocus
      onBlur={() => onClose(true)}
      onChange={(event) => onChange(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onClose(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          onClose(false);
        }
      }}
      type="text"
      value={value}
    />
  );
}
