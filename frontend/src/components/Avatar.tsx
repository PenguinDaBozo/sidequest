import { useState } from "react";

export default function Avatar({ initials, large = false, compact = false, imageUrl }: { initials: string; large?: boolean; compact?: boolean; imageUrl?: string | null }) {
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const showImage = Boolean(imageUrl) && failedImageUrl !== imageUrl;
  return (
    <span
      className={`relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-[#BED8D4] font-bold text-[#174F72] ${
        large ? "h-28 w-28 text-3xl sm:h-36 sm:w-36 sm:text-4xl" : compact ? "h-11 w-11 text-sm" : "h-10 w-10 text-sm"
      }`}
    >
      {showImage ? <img key={imageUrl} src={imageUrl!} alt="" onError={() => setFailedImageUrl(imageUrl ?? null)} className="absolute inset-0 block h-full w-full rounded-full object-cover object-center" /> : initials}
    </span>
  );
}
