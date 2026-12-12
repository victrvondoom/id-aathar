import { Fragment, useEffect, useRef, useState } from 'react';

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A number that counts to its new value with an ease-out curve. The final value is always exact; the text is
 * announced only as the settled value (a visually hidden copy), so screen readers never hear the intermediate frames.
 */
export function AnimatedNumber({ value, duration = 900, className }: { value: number; duration?: number; className?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value || reduced()) { from.current = value; setShown(value); return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 4);
      setShown(Math.round(start + (value - start) * eased));
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); from.current = value; };
  }, [value, duration]);
  return <span className={`tabular-nums ${className ?? ''}`}><span className="sr-only">{value.toLocaleString('en-IN')}</span><span aria-hidden>{shown.toLocaleString('en-IN')}</span></span>;
}

/** A sentence whose words rise in one after another. Assistive technology reads one hidden copy of the whole sentence. */
export function KineticText({ text, className, start = 0 }: { text: string; className?: string; start?: number }) {
  const words = text.split(' ');
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      {words.map((w, i) => (
        // An ordinary space between the spans (not inside them): kept between inline-blocks, and the line can still wrap.
        <Fragment key={`${w}-${i}`}><span aria-hidden className="word" style={{ ['--i' as string]: i + start }}>{w}</span>{i < words.length - 1 ? ' ' : ''}</Fragment>
      ))}
    </span>
  );
}
