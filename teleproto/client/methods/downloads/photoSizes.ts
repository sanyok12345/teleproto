import { Api } from "../../../tl";

type AnySize = Api.TypePhotoSize | Api.TypeVideoSize;

export function byteCount(size: AnySize): number {
    if (size instanceof Api.PhotoSizeProgressive) return Math.max(...size.sizes);
    if (size instanceof Api.PhotoStrippedSize || size instanceof Api.PhotoCachedSize) return size.bytes.length;
    return size instanceof Api.PhotoSize || size instanceof Api.VideoSize ? size.size : 0;
}

export function getThumb(thumbs: AnySize[], thumb?: number | string | AnySize): AnySize | undefined {
    const usable = [...thumbs].sort((a, b) => byteCount(a) - byteCount(b)).filter((size) => !(size instanceof Api.PhotoPathSize));
    if (thumb == undefined) return usable.at(-1);
    if (typeof thumb === "number") return usable[thumb];
    if (typeof thumb === "string") return usable.find((size) => "type" in size && size.type === thumb);
    const isKnown =
        thumb instanceof Api.PhotoSize ||
        thumb instanceof Api.PhotoSizeProgressive ||
        thumb instanceof Api.PhotoCachedSize ||
        thumb instanceof Api.PhotoStrippedSize ||
        thumb instanceof Api.VideoSize;
    return isKnown ? thumb : undefined;
}
