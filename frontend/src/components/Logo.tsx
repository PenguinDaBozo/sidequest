export default function Logo({ decorative = false }: { decorative?: boolean }) {
  return <svg
    className="brand-logo"
    width={580}
    height={153}
    viewBox="0 0 580 153.35"
    role={decorative ? undefined : "img"}
    aria-label={decorative ? undefined : "Busy Beaver"}
    aria-hidden={decorative || undefined}
  >
    <image href="/busy-beaver-mark.svg" x="0" y="0" width="140" height="153.35" />
    <text
      fontFamily='"Inter Variable", Inter, sans-serif'
      fontSize="77.86"
      fontWeight="700"
      letterSpacing="-.08em"
      style={{ fontVariationSettings: "'opsz' 14, 'wght' 700" }}
    >
      <tspan x="148.74" y="67.26">Busy</tspan>
      <tspan x="148.74" y="128.26">Beaver</tspan>
    </text>
  </svg>;
}
