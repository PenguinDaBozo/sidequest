export default function Avatar({ initials, large = false, compact = false, imageUrl }: { initials: string; large?: boolean; compact?: boolean; imageUrl?: string | null }) {
  return (
    <span
      className={`grid shrink-0 place-items-center overflow-hidden rounded-full bg-[#BED8D4] font-bold text-[#174F72] ${
        large ? "h-28 w-28 text-3xl sm:h-36 sm:w-36 sm:text-4xl" : compact ? "h-11 w-11 text-sm" : "h-10 w-10 text-sm"
      }`}
    >
      {imageUrl ? <img src={imageUrl} alt="" className="h-full w-full object-cover" /> : initials}
    </span>
  );
}
