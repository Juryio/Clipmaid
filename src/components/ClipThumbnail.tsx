import { useEffect, useState } from "react";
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
  const [thumbFailed, setThumbFailed] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);

  useEffect(() => {
    setThumbFailed(false);
  }, [thumbnailUrl]);

  useEffect(() => {
    setVideoFailed(false);
  }, [videoUrl]);

  if (thumbnailUrl && !thumbFailed) {
    return (
      <img
        src={thumbnailUrl}
        alt={alt}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        onError={() => setThumbFailed(true)}
        className="h-full w-full bg-frame object-cover"
      />
    );
  }

  if (videoUrl && !videoFailed) {
    return (
      <video
        src={videoUrl}
        poster={thumbFailed ? undefined : thumbnailUrl}
        muted
        playsInline
        preload="metadata"
        aria-label={alt}
        onError={() => setVideoFailed(true)}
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
