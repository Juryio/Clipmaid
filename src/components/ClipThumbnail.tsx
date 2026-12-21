import { Film } from "lucide-react";

interface ClipThumbnailProps {
  thumbnailUrl?: string;
  videoUrl?: string;
  alt?: string;
  priority?: boolean;
}

export function ClipThumbnail({
  thumbnailUrl,
  videoUrl,
  alt = "Clip Vorschaubild",
  priority = false,
}: ClipThumbnailProps) {
  if (thumbnailUrl) {
    return (
      <img
        src={thumbnailUrl}
        alt={alt}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        className="h-full w-full bg-frame object-cover"
      />
    );
  }

  if (videoUrl) {
    return (
      <video
        src={videoUrl}
        poster={thumbnailUrl}
        muted
        playsInline
        preload="metadata"
        aria-label={alt}
        className="h-full w-full bg-frame object-cover"
      />
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-frame text-muted">
      <Film className="h-8 w-8" aria-hidden="true" />
    </div>
  );
}
