/**
 * Empty salon chair with a little swinging sign, snipping scissors and twinkles.
 * Decorative only (aria-hidden); colours come from the design tokens via CSS classes.
 */
export default function NotFoundArt({ sign }: { sign: [string, string] }) {
  return (
    <svg className="nf-art" viewBox="0 0 260 220" width="260" height="220" aria-hidden="true" focusable="false">
      {/* floor shadow */}
      <ellipse className="nf-ink" cx="130" cy="203" rx="74" ry="8" opacity="0.08" />

      {/* chair */}
      <ellipse className="nf-ink" cx="130" cy="193" rx="44" ry="9" />
      <rect className="nf-ink" x="124" y="148" width="12" height="44" rx="3" />
      <rect className="nf-ink" x="102" y="166" width="56" height="8" rx="4" />
      <rect className="nf-ink" x="74" y="118" width="6" height="18" rx="2" />
      <rect className="nf-ink" x="180" y="118" width="6" height="18" rx="2" />
      <rect className="nf-teal" x="92" y="50" width="76" height="88" rx="22" />
      <rect x="103" y="61" width="54" height="66" rx="15" fill="none" stroke="#fff" strokeOpacity="0.28" strokeWidth="2" strokeDasharray="5 5" />
      <rect className="nf-ink" x="125" y="40" width="10" height="12" rx="2" />
      <rect className="nf-teal" x="108" y="26" width="44" height="17" rx="8.5" />
      <rect className="nf-teal" x="80" y="128" width="100" height="26" rx="13" />
      <rect className="nf-ink" x="64" y="110" width="32" height="11" rx="5.5" />
      <rect className="nf-ink" x="164" y="110" width="32" height="11" rx="5.5" />

      {/* swinging sign */}
      <g className="nf-sign">
        <path className="nf-string" d="M120 36 L106 72 M140 36 L154 72" />
        <circle className="nf-ink" cx="120" cy="36" r="2.5" />
        <circle className="nf-ink" cx="140" cy="36" r="2.5" />
        <rect className="nf-amber" x="92" y="68" width="76" height="38" rx="9" />
        <text className="nf-sign-text" x="130" y="84" textAnchor="middle">{sign[0]}</text>
        <text className="nf-sign-text" x="130" y="98" textAnchor="middle">{sign[1]}</text>
      </g>

      {/* scissors */}
      <g transform="translate(206 34) rotate(24)">
        <g className="nf-snip nf-snip-a">
          <circle cx="-6" cy="16" r="6.5" className="nf-ring" />
          <path className="nf-blade" d="M-1 12 L24 -6" />
        </g>
        <g className="nf-snip nf-snip-b">
          <circle cx="6" cy="16" r="6.5" className="nf-ring" />
          <path className="nf-blade" d="M1 12 L-24 -6" />
        </g>
        <circle className="nf-amber" cx="0" cy="8.5" r="2.5" />
      </g>

      {/* twinkles */}
      <path className="nf-amber nf-twinkle" d="M44 46 l3 8 8 3 -8 3 -3 8 -3 -8 -8 -3 8 -3z" />
      <path className="nf-teal nf-twinkle nf-twinkle-2" d="M216 122 l2 5.5 5.5 2 -5.5 2 -2 5.5 -2 -5.5 -5.5 -2 5.5 -2z" />
      <path className="nf-amber nf-twinkle nf-twinkle-3" d="M34 150 l1.6 4.4 4.4 1.6 -4.4 1.6 -1.6 4.4 -1.6 -4.4 -4.4 -1.6 4.4 -1.6z" />
      <circle className="nf-teal nf-twinkle nf-twinkle-3" cx="66" cy="88" r="3" />
      <circle className="nf-amber nf-twinkle nf-twinkle-2" cx="198" cy="168" r="3.5" />
    </svg>
  );
}
