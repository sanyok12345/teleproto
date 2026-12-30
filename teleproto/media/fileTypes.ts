import type { CustomFile } from "../client/methods/uploads";
import { Api } from "../tl/api";
import { getInputPhoto } from "./inputFiles";

const OCTET_STREAM = "application/octet-stream";

function mimeTypes(): typeof import("mime") {
    return require("mime");
}

interface GetAttributesParams {
    attributes?: any;
    mimeType?: string;
    forceDocument?: boolean;
    voiceNote?: boolean;
    videoNote?: boolean;
    supportsStreaming?: boolean;
    thumb?: any;
}

function extensionOf(file: any): string {
    if (typeof file === "string") return "." + file.split(".").pop();
    return "name" in file ? extensionOf(file.name) : getExtension(file);
}

function hasMimeType(file: any, prefix: string): boolean {
    return (mimeTypes().getType("a" + extensionOf(file)) || "").startsWith(prefix);
}

/** Whether the file has an audio MIME type, going by its extension. */
export function isAudio(file: any): boolean {
    return hasMimeType(file, "audio/");
}

/** Whether the file is a PNG or JPEG image, going by its extension. */
export function isImage(file: any): boolean {
    return [".png", ".jpg", ".jpeg"].includes(extensionOf(file).toLowerCase());
}

/** Whether the file is a GIF, going by its extension. */
export function isGif(file: any): boolean {
    return extensionOf(file).toLowerCase() === ".gif";
}

function isPhoto(media: unknown): boolean {
    if (media instanceof Api.UserProfilePhoto || media instanceof Api.ChatPhoto) return true;
    try {
        getInputPhoto(media);
        return true;
    } catch {
        return false;
    }
}

export function getExtension(media: any): string {
    if (isPhoto(media)) return ".jpg";
    const file = media instanceof Api.MessageMediaDocument ? media.document : media;
    const isDocument = file instanceof Api.Document || file instanceof Api.WebDocument || file instanceof Api.WebDocumentNoProxy;
    if (!isDocument || file.mimeType === OCTET_STREAM) return "";
    return mimeTypes().getExtension(file.mimeType) || "";
}

function nameOf(file: File | CustomFile | Api.TypeInputFile | string): string {
    if (typeof file === "string") return file;
    return ("name" in file && file.name) || "unnamed";
}

function noteMimeType(isVoice: boolean, isRoundVideo: boolean): string | undefined {
    if (isVoice) return "audio/ogg";
    return isRoundVideo ? "video/mp4" : undefined;
}

/**
 * Returns the attributes and the MIME type of the document that the given file becomes.
 * The given `attributes` replace the ones of the same kind.
 */
export function getAttributes(
    file: File | CustomFile | Api.TypeInputFile | string,
    {
        attributes = null,
        mimeType,
        forceDocument = false,
        voiceNote = false,
        videoNote = false,
        supportsStreaming = false,
    }: GetAttributesParams
) {
    const name = nameOf(file);
    const knownType = mimeTypes().getType(name);
    const isVoice = voiceNote && !knownType;
    const isRoundVideo = videoNote && !knownType;
    const byKind = new Map<Function, Api.TypeDocumentAttribute>();
    const set = (attribute: Api.TypeDocumentAttribute) => byKind.set(attribute.constructor, attribute);
    set(new Api.DocumentAttributeFilename({ fileName: name.split(/[\\/]/).pop() || "" }));
    if (isAudio(file) || isVoice) set(new Api.DocumentAttributeAudio({ voice: voiceNote, duration: 0 }));
    if (!forceDocument && (hasMimeType(file, "video/") || isRoundVideo)) {
        set(new Api.DocumentAttributeVideo({ roundMessage: videoNote, w: 1, h: 1, duration: 0, supportsStreaming }));
    }
    if (videoNote) {
        const audio = byKind.get(Api.DocumentAttributeAudio);
        if (audio instanceof Api.DocumentAttributeAudio) audio.voice = true;
        else set(new Api.DocumentAttributeAudio({ duration: 0, voice: true }));
    }
    if (attributes) for (const attribute of attributes) set(attribute);
    return {
        attrs: [...byKind.values()],
        mimeType: mimeType === undefined ? knownType || noteMimeType(isVoice, isRoundVideo) || OCTET_STREAM : mimeType,
    };
}
