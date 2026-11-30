import { Film } from "lucide-react";

interface ClipThumbnailProps {
  thumbnailUrl?: string;
  videoUrl?: string;
  alt?: string;
}

export function ClipThumbnail({
  thumbnailUrl,
  videoUrl,
  alt = "Clip Vorschaubild",
}: ClipThumbnailProps) {
  if (thumbnailUrl) {
    return (
      <img
        src={thumbnailUrl}
        alt={alt}
        loading="lazy"
        className="h-full w-full object-cover"
      />
    );
  }

  if (videoUrl) {
    return (
      <video
        src={videoUrl}
        muted
        playsInline
        preload="metadata"
        className="h-full w-full object-cover"
      />
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#161926] to-[#0d0f17] text-zinc-600">
      <Film className="h-8 w-8" />
    </div>
  );
}
