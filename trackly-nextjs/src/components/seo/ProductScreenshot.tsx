import Image from 'next/image';

/**
 * Livesov Overview screenshot for money pages, so a searcher sees the product
 * straight away. Pass the page's main keyword as `alt` (Google reads the
 * first image's alt as a relevance hint).
 *
 * The picture is the current dashboard with a made-up client ("Example HVAC",
 * example.com) and example numbers: no real person, client or result. Rebuild
 * it with tests/e2e-public/product-shot.cjs when the Overview changes, and
 * keep every caption true for what the picture shows. width/height reserve
 * the box (the file is 1848x1080, twice the 924x540 it is shown at).
 */
export default function ProductScreenshot({
  alt,
  caption,
  priority = false,
}: {
  alt: string;
  caption?: string;
  priority?: boolean;
}) {
  return (
    <figure className="ls-figure">
      <div className="ls-figure-frame">
        <Image
          src="/product-overview-shot.webp"
          alt={alt}
          width={924}
          height={540}
          priority={priority}
          sizes="(max-width: 1000px) 100vw, 976px"
        />
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
