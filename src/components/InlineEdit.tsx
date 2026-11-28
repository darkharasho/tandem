import { useEffect, useRef, useState } from 'react';

interface Props {
  initial: string;
  placeholder?: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
  className?: string;
}

/** A text input that commits on Enter/blur and cancels on Escape. */
export function InlineEdit({ initial, placeholder, onCommit, onCancel, className = '' }: Props) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = value.trim();
    if (commit && v && v !== initial) onCommit(v);
    else onCancel();
  };

  return (
    <input
      ref={ref}
      value={value}
      placeholder={placeholder}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
        e.stopPropagation();
      }}
      onBlur={() => finish(true)}
      maxLength={120}
      className={`no-drag rounded-md border border-strong bg-s2 px-2 text-fg outline-none ${className}`}
    />
  );
}
