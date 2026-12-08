// Shared class lists for controls, so every button of a kind looks the same.

const base =
  'inline-flex items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45'

export const buttonClass = {
  primary: `${base} bg-ember px-3.5 py-2 font-semibold text-night hover:bg-[#ff8a3d] disabled:hover:bg-ember`,
  secondary: `${base} border border-rail-strong bg-stall-raised px-3 py-2 text-ink hover:border-hay-dim hover:bg-[#1d2944]`,
  danger: `${base} bg-alarm px-3.5 py-2 font-semibold text-night hover:bg-[#ff8a94]`,
  quiet: `${base} px-2.5 py-1.5 text-hay hover:bg-stall-raised hover:text-ink`,
  icon: `${base} size-9 text-hay hover:bg-stall-raised hover:text-ink`,
  /** A secondary button for tight spots, such as the cards of loaded models. */
  compact: `${base.replace('text-sm', 'text-xs')} border border-rail-strong bg-stall-raised px-2.5 py-1.5 text-ink hover:border-hay-dim hover:bg-[#1d2944]`,
}

export const inputClass =
  'rounded-lg border border-rail-strong bg-night px-3 py-2 text-ink placeholder:text-hay-dim focus-visible:border-ember focus-visible:outline-none aria-invalid:border-alarm disabled:opacity-60'
