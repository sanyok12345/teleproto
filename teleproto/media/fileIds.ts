import { Buffer } from "../platform";
import { toNativeBigInt } from "../platform/bigInt";
import { Api } from "../tl/api";
import { Reader } from "../tl/binary/Reader";

const WEB_LOCATION_FLAG = 0x01000000;
const PACKED_REFERENCE_FLAG = 0x01000000;
const FILE_REFERENCE_FLAG = 0x02000000;
const FILE_TYPE_MASK = 0x00ffffff;
const BOT_API_VERSIONS = [2, 4];
const MAX_PACKED_REFERENCE = 255;

enum BotFileType {
    Thumbnail = 0,
    ProfilePhoto = 1,
    Photo = 2,
    Voice = 3,
    Video = 4,
    Document = 5,
    Encrypted = 6,
    Temp = 7,
    Sticker = 8,
    Audio = 9,
    Animation = 10,
    EncryptedThumbnail = 11,
    Wallpaper = 12,
    VideoNote = 13,
    SecureRaw = 14,
    Secure = 15,
    Background = 16,
    DocumentAsFile = 17,
    PhotoStory = 20,
    SelfDestructingPhoto = 22,
}

const PHOTO_FILE_TYPES = new Set([
    BotFileType.ProfilePhoto,
    BotFileType.Photo,
    BotFileType.PhotoStory,
    BotFileType.SelfDestructingPhoto,
]);

type PackableMedia = Api.Document | Api.Photo | Api.InputDocument | Api.InputPhoto;

function unpackZeros(data: Buffer): Buffer {
    const unpacked = data.toString("latin1").replace(/\0(.)/gs, (_, count: string) => "\0".repeat(count.charCodeAt(0)));
    return Buffer.from(unpacked, "latin1");
}

function packZeros(data: Buffer): Buffer {
    const packed = data.toString("latin1").replace(/\0{1,255}/g, (zeros) => "\0" + String.fromCharCode(zeros.length));
    return Buffer.from(packed, "latin1");
}

function readFileReference(reader: Reader, typeWithFlags: number): Buffer {
    if (typeWithFlags & FILE_REFERENCE_FLAG) return Buffer.from(reader.tgReadBytes());
    if (typeWithFlags & PACKED_REFERENCE_FLAG) return Buffer.from(reader.read(reader.readByte()));
    return Buffer.alloc(0);
}

function isFileIdEnd(rest: Buffer, typeWithFlags: number): boolean {
    if (!rest.length) return true;
    return !(typeWithFlags & WEB_LOCATION_FLAG) && BOT_API_VERSIONS.includes(rest[rest.length - 1]);
}

/**
 * Decodes a bot API file_id into the corresponding InputDocument/InputPhoto.
 * @param fileId The bot API file_id string, or a string made by {@link packBotFileId}
 * @returns InputDocument, InputPhoto, or undefined if decoding fails
 */
export function resolveBotFileId(
    fileId: string
): Api.InputDocument | Api.InputPhoto | undefined {
    try {
        const data = Buffer.from(fileId.replace(/-/g, "+").replace(/_/g, "/"), "base64");
        const reader = new Reader(unpackZeros(data));
        const typeWithFlags = reader.readInt(false);
        reader.readInt();
        const fileReference = readFileReference(reader, typeWithFlags);
        const media = { id: reader.readLong(), accessHash: reader.readLong(), fileReference };
        if (!isFileIdEnd(reader.read(), typeWithFlags)) return undefined;
        return PHOTO_FILE_TYPES.has(typeWithFlags & FILE_TYPE_MASK) ? new Api.InputPhoto(media) : new Api.InputDocument(media);
    } catch {
        return undefined;
    }
}

function documentType({ mimeType, attributes }: Api.Document): BotFileType {
    if (mimeType === "audio/ogg") return BotFileType.Voice;
    if (mimeType?.startsWith("audio/")) return BotFileType.Audio;
    if (mimeType?.startsWith("video/")) {
        const isRound = attributes?.some((attribute) => attribute instanceof Api.DocumentAttributeVideo && attribute.roundMessage);
        return isRound ? BotFileType.VideoNote : BotFileType.Video;
    }
    if (mimeType === "application/x-tgsticker" || mimeType === "image/webp") return BotFileType.Sticker;
    return mimeType === "image/gif" ? BotFileType.Animation : BotFileType.Document;
}

function fileTypeOf(media: PackableMedia): BotFileType {
    if (media instanceof Api.Document) return documentType(media);
    return media instanceof Api.InputDocument ? BotFileType.Document : BotFileType.Photo;
}

/**
 * Encodes a document or photo into a string that {@link resolveBotFileId} reads.
 * It is not a file_id: the Bot API and other libraries do not accept it.
 * @param media The media object (Document, Photo, etc.)
 * @returns The encoded string, or undefined if encoding fails
 */
export function packBotFileId(
    media: Api.Document | Api.Photo | Api.TypeInputDocument | Api.TypeInputPhoto
): string | undefined {
    const isReceived = media instanceof Api.Document || media instanceof Api.Photo;
    if (!isReceived && !(media instanceof Api.InputDocument || media instanceof Api.InputPhoto)) return undefined;
    try {
        const reference = Buffer.from(isReceived ? media.fileReference : media.fileReference || "");
        if (reference.length > MAX_PACKED_REFERENCE) return undefined;
        const packedReference = reference.length ? Buffer.concat([Buffer.from([reference.length]), reference]) : reference;
        const file = Buffer.concat([Buffer.alloc(8), packedReference, Buffer.alloc(16)]);
        file.writeUInt32LE(fileTypeOf(media) | (reference.length ? PACKED_REFERENCE_FLAG : 0), 0);
        file.writeUInt32LE(isReceived ? media.dcId : 0, 4);
        file.writeBigInt64LE(toNativeBigInt(media.id), 8 + packedReference.length);
        file.writeBigInt64LE(toNativeBigInt(media.accessHash), 16 + packedReference.length);
        return packZeros(file).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    } catch {
        return undefined;
    }
}
