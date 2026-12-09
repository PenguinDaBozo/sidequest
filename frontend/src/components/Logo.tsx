export default function Logo({ decorative = false }: { decorative?: boolean }) {
  return <img className="brand-logo" src="/busy-beaver-logo.svg" width={862} height={282} alt={decorative ? "" : "Busy Beaver"} />;
}
