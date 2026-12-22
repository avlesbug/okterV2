import { useEffect, useState } from 'react';

interface Props {
  value: number;
  onChange: (value: number) => void;
  allowDecimal?: boolean;
  min?: number;
  max?: number;
  className?: string;
  ariaLabel?: string;
}

/**
 * Mobile-friendly numeric input:
 * - Shows iOS numeric/decimal keypad via inputMode
 * - Allows clearing the field cleanly while typing (no stubborn leading "0")
 * - Accepts both "." and "," for decimals (handy for Norwegian/European keyboards)
 */
export function NumericInput({
  value,
  onChange,
  allowDecimal = false,
  min = 0,
  max,
  className = '',
  ariaLabel,
}: Props) {
  const [text, setText] = useState<string>(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(String(value));
    }
  }, [value, focused]);

  function handleChange(raw: string) {
    const normalized = allowDecimal ? raw.replace(',', '.') : raw;
    const pattern = allowDecimal ? /^\d*\.?\d*$/ : /^\d*$/;
    if (!pattern.test(normalized)) return;

    // Strip redundant leading zeros like "02" -> "2" (keep "0" and "0.5")
    const cleaned = normalized.replace(/^0+(?=\d)/, '');
    setText(cleaned);

    if (cleaned === '' || cleaned === '.') {
      onChange(min);
      return;
    }

    const parsed = Number(cleaned);
    if (!Number.isNaN(parsed)) {
      const clamped = max !== undefined ? Math.min(max, parsed) : parsed;
      onChange(Math.max(min, clamped));
    }
  }

  function handleBlur() {
    setFocused(false);
    const parsed = Number(text);
    if (text === '' || text === '.' || Number.isNaN(parsed)) {
      onChange(min);
      setText(String(min));
      return;
    }
    const clamped = max !== undefined ? Math.min(max, Math.max(min, parsed)) : Math.max(min, parsed);
    onChange(clamped);
    setText(String(clamped));
  }

  return (
    <input
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      aria-label={ariaLabel}
      value={text}
      onFocus={(e) => {
        setFocused(true);
        if (text === '0') {
          setText('');
        } else {
          e.currentTarget.select();
        }
      }}
      onChange={(e) => handleChange(e.target.value)}
      onBlur={handleBlur}
      className={className}
    />
  );
}
