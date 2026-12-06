import { useEffect, useState } from "react";
import { t } from "../i18n";
import { imageDataUrl } from "../lib/images";
import type { ImageRef } from "../types";

/** Miniatura di un'immagine salvata; un clic la ingrandisce o la riduce. */
export function ImageThumb({ image }: { image: ImageRef }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let alive = true;
    imageDataUrl(image).then((u) => alive && setUrl(u)).catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [image.file]);
  if (failed) return <span className="image-missing">{t.chat.imageMissing(image.name)}</span>;
  if (!url) return <span className="image-thumb image-loading" />;
  return (
    <button type="button" className={"image-thumb" + (big ? " image-big" : "")} title={image.name} onClick={() => setBig(!big)}>
      <img src={url} alt={image.name} />
    </button>
  );
}

export function ImageList({ images }: { images?: ImageRef[] }) {
  if (!images?.length) return null;
  return (
    <div className="image-list">
      {images.map((img) => <ImageThumb key={img.file} image={img} />)}
    </div>
  );
}
