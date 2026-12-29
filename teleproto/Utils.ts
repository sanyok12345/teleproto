import bigInt = require("big-integer");
import mime from "mime";
import type { CustomFile } from "./client/methods/uploads";
import type { Entity, EntityLike, MessageIDLike } from "./define";
import type { EntityCache } from "./entityCache";
import { returnBigInt, unionId } from "./Helpers";
import { Api } from "./tl/api";
import { Buffer } from "./platform";
import { toNativeBigInt } from "./platform/bigInt";

export function getFileInfo(
    fileLocation:
        | Api.Message
        | Api.MessageMediaDocument
        | Api.MessageMediaPhoto
        | Api.TypeInputFileLocation
): {
    dcId?: number;
    location: Api.TypeInputFileLocation;
    size?: bigInt.BigInteger;
} {
    if (!fileLocation || !fileLocation.SUBCLASS_OF_ID) {
        _raiseCastFail(fileLocation, "InputFileLocation");
    }
    if (fileLocation.SUBCLASS_OF_ID == unionId("InputFileLocation")) {
        return {
            dcId: undefined,
            location: fileLocation as Api.TypeInputFileLocation,
            size: undefined,
        };
    }
    let location: unknown = fileLocation;
    if (location instanceof Api.Message) {
        location = location.media;
    }
    if (location instanceof Api.MessageMediaDocument) {
        location = location.document;
    } else if (location instanceof Api.MessageMediaPhoto) {
        location = location.photo;
    }

    if (location instanceof Api.Document) {
        return {
            dcId: location.dcId,
            location: new Api.InputDocumentFileLocation({
                id: location.id,
                accessHash: location.accessHash,
                fileReference: location.fileReference,
                thumbSize: "",
            }),
            size: location.size,
        };
    } else if (location instanceof Api.Photo) {
        return {
            dcId: location.dcId,
            location: new Api.InputPhotoFileLocation({
                id: location.id,
                accessHash: location.accessHash,
                fileReference: location.fileReference,
                thumbSize: location.sizes[location.sizes.length - 1].type,
            }),
            size: bigInt(
                _photoSizeByteCount(
                    location.sizes[location.sizes.length - 1]
                ) || 0
            ),
        };
    }
    _raiseCastFail(fileLocation, "InputFileLocation");
}

/**
 * Turns the given iterable into chunks of the specified size,
 * which is 100 by default since that's what Telegram uses the most.
 */
export function* chunks<T>(arr: T[], size = 100): Generator<T[]> {
    for (let i = 0; i < arr.length; i += size) {
        yield arr.slice(i, i + size);
    }
}

import TypeInputFile = Api.TypeInputFile;

const USERNAME_RE = new RegExp(
    "@|(?:https?:\\/\\/)?(?:www\\.)?" +
        "(?:telegram\\.(?:me|dog)|t\\.me)\\/(@|joinchat\\/)?",
    "i"
);

const JPEG_HEADER = Buffer.from(
    "ffd8ffe000104a46494600010100000100010000ffdb004300281c1e231e19282321232d2b28303c64413c37373c7b585d4964918099968f808c8aa0b4e6c3a0aadaad8a8cc8ffcbdaeef5ffffff9bc1fffffffaffe6fdfff8ffdb0043012b2d2d3c353c76414176f8a58ca5f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8ffc00011080000000003012200021101031101ffc4001f0000010501010101010100000000000000000102030405060708090a0bffc400b5100002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffc4001f0100030101010101010101010000000000000102030405060708090a0bffc400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9faffda000c03010002110311003f00",
    "hex"
);
const JPEG_FOOTER = Buffer.from("ffd9", "hex");

const TG_JOIN_RE = new RegExp("tg:\\/\\/(join)\\?invite=", "i");

const VALID_USERNAME_RE = new RegExp(
    "^([a-z]((?!__)[\\w\\d]){2,30}[a-z\\d]|gif|vid|" +
        "pic|bing|wiki|imdb|bold|vote|like|coub)$",
    "i"
);

function _raiseCastFail(entity: any, target: string): never {
    let toWrite = entity;
    if (typeof entity === "object" && "className" in entity) {
        toWrite = entity.className;
    }
    throw new Error(`Cannot cast ${toWrite} to any kind of ${target}`);
}

/**
 Gets the input peer for the given "entity" (user, chat or channel).

 A ``TypeError`` is raised if the given entity isn't a supported type
 or if ``check_hash is True`` but the entity's ``accessHash is None``
 *or* the entity contains ``min`` information. In this case, the hash
 cannot be used for general purposes, and thus is not returned to avoid
 any issues which can derive from invalid access hashes.

 Note that ``checkHash`` **is ignored** if an input peer is already
 passed since in that case we assume the user knows what they're doing.
 This is key to getting entities by explicitly passing ``hash = 0``.

 * @param entity
 * @param allowSelf
 * @param checkHash
 */
export function getInputPeer(
    entity: any,
    allowSelf = true,
    checkHash = true
): Api.TypeInputPeer {
    if (entity.SUBCLASS_OF_ID === undefined) {
        // e.g. custom.Dialog (can't cyclic import).
        if (allowSelf && "inputEntity" in entity) {
            return entity.inputEntity;
        } else if ("entity" in entity) {
            return getInputPeer(entity.entity);
        } else {
            _raiseCastFail(entity, "InputPeer");
        }
    }
    if (entity.SUBCLASS_OF_ID === unionId("InputPeer")) {

        return entity;
    }

    if (entity instanceof Api.User) {
        if (entity.self && allowSelf) {
            return new Api.InputPeerSelf();
        } else if (
            (entity.accessHash != null && !entity.min) ||
            !checkHash
        ) {
            return new Api.InputPeerUser({
                userId: entity.id,
                accessHash: entity.accessHash || bigInt(0),
            });
        } else {
            throw new Error("User without accessHash or min cannot be input");
        }
    }
    if (
        entity instanceof Api.Chat ||
        entity instanceof Api.ChatEmpty ||
        entity instanceof Api.ChatForbidden
    ) {
        return new Api.InputPeerChat({ chatId: entity.id });
    }
    if (entity instanceof Api.Channel || entity instanceof Api.Community) {
        if ((entity.accessHash != null && !entity.min) || !checkHash) {
            return new Api.InputPeerChannel({
                channelId: entity.id,
                accessHash: entity.accessHash || bigInt(0),
            });
        } else {
            throw new TypeError(
                "Channel without accessHash or min info cannot be input"
            );
        }
    }
    if (
        entity instanceof Api.ChannelForbidden ||
        entity instanceof Api.CommunityForbidden
    ) {
        // "channelForbidden are never min", and since their hash is
        // also not optional, we assume that this truly is the case.
        return new Api.InputPeerChannel({
            channelId: entity.id,
            accessHash: entity.accessHash || bigInt(0),
        });
    }

    if (entity instanceof Api.InputUser) {
        return new Api.InputPeerUser({
            userId: entity.userId,
            accessHash: entity.accessHash,
        });
    }
    if (entity instanceof Api.InputChannel) {
        return new Api.InputPeerChannel({
            channelId: entity.channelId,
            accessHash: entity.accessHash,
        });
    }
    if (entity instanceof Api.UserEmpty) {
        return new Api.InputPeerEmpty();
    }
    if (entity instanceof Api.UserFull) {
        return getInputPeer(entity.id);
    }

    if (entity instanceof Api.ChatFull) {
        return new Api.InputPeerChat({ chatId: entity.id });
    }

    if (entity instanceof Api.PeerChat) {
        return new Api.InputPeerChat({
            chatId: entity.chatId,
        });
    }

    _raiseCastFail(entity, "InputPeer");
}

export function _photoSizeByteCount(size: Api.TypePhotoSize) {
    if (size instanceof Api.PhotoSize) {
        return size.size;
    } else if (size instanceof Api.PhotoStrippedSize) {
        if (size.bytes.length < 3 || size.bytes[0] != 1) {
            return size.bytes.length;
        }
        return size.bytes.length + 622;
    } else if (size instanceof Api.PhotoCachedSize) {
        return size.bytes.length;
    } else if (size instanceof Api.PhotoSizeEmpty) {
        return 0;
    } else if (size instanceof Api.PhotoSizeProgressive) {
        return size.sizes[size.sizes.length - 1];
    } else {
        return undefined;
    }
}

export function _getEntityPair(
    entityId: string,
    entities: Map<string, Entity>,
    cache: EntityCache,
    getInputPeerFunction: any = getInputPeer
): [Entity?, Api.TypeInputPeer?] {
    const entity = entities.get(entityId);
    let inputEntity;
    try {
        inputEntity = cache.get(entityId);
    } catch (e: any) {
        try {
            inputEntity = getInputPeerFunction(entity);
        } catch (e) {}
    }
    return [entity, inputEntity];
}

export function getInnerText(text: string, entities: Api.TypeMessageEntity[]) {
    const result: string[] = [];
    entities.forEach(function (value, key) {
        const start = value.offset;
        const end = value.offset + value.length;
        result.push(text.slice(start, end));
    });
    return result;
}

/**
 Similar to :meth:`get_input_peer`, but for :tl:`InputChannel`'s alone.

 .. important::

 This method does not validate for invalid general-purpose access
 hashes, unlike `get_input_peer`. Consider using instead:
 ``get_input_channel(get_input_peer(channel))``.

 * @param entity
 * @returns {InputChannel|*}
 */
export function getInputChannel(entity: EntityLike): Api.TypeInputChannel {
    if (
        typeof entity === "string" ||
        typeof entity == "number" ||
        typeof entity == "bigint" ||
        bigInt.isInstance(entity)
    ) {
        _raiseCastFail(entity, "InputChannel");
    }
    if (entity.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(entity, "InputChannel");
    }
    if (entity.SUBCLASS_OF_ID === unionId("InputChannel")) {

        return entity as Api.TypeInputChannel;
    }
    if (
        entity instanceof Api.Channel ||
        entity instanceof Api.ChannelForbidden ||
        entity instanceof Api.Community ||
        entity instanceof Api.CommunityForbidden
    ) {
        return new Api.InputChannel({
            channelId: entity.id,
            accessHash: entity.accessHash || bigInt.zero,
        });
    }

    if (entity instanceof Api.InputPeerChannel) {
        return new Api.InputChannel({
            channelId: entity.channelId,
            accessHash: entity.accessHash,
        });
    }
    if (entity instanceof Api.InputPeerChannelFromMessage) {
        return new Api.InputChannelFromMessage({
            peer: entity.peer,
            msgId: entity.msgId,
            channelId: entity.channelId,
        });
    }
    _raiseCastFail(entity, "InputChannel");
}

/**
 Similar to :meth:`getInputPeer`, but for :tl:`InputUser`'s alone.

 .. important::

 This method does not validate for invalid general-purpose access
 hashes, unlike `get_input_peer`. Consider using instead:
 ``get_input_channel(get_input_peer(channel))``.

 * @param entity
 */
export function getInputUser(entity: EntityLike): Api.TypeInputUser {
    if (
        typeof entity === "string" ||
        typeof entity == "number" ||
        typeof entity == "bigint" ||
        bigInt.isInstance(entity)
    ) {
        _raiseCastFail(entity, "InputUser");
    }

    if (entity.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(entity, "InputUser");
    }
    if (entity.SUBCLASS_OF_ID === unionId("InputUser")) {

        return entity as unknown as Api.TypeInputUser;
    }

    if (entity instanceof Api.User) {
        if (entity.self) {
            return new Api.InputUserSelf();
        } else {
            return new Api.InputUser({
                userId: entity.id,
                accessHash: entity.accessHash || bigInt.zero,
            });
        }
    }
    if (entity instanceof Api.InputPeerSelf) {
        return new Api.InputUserSelf();
    }
    if (
        entity instanceof Api.UserEmpty ||
        entity instanceof Api.InputPeerEmpty
    ) {
        return new Api.InputUserEmpty();
    }
    if (entity instanceof Api.UserFull) {
        return getInputUser(entity);
    }

    if (entity instanceof Api.InputPeerUser) {
        return new Api.InputUser({
            userId: entity.userId,
            accessHash: entity.accessHash,
        });
    }
    if (entity instanceof Api.InputPeerUserFromMessage) {
        return new Api.InputUserFromMessage({
            userId: entity.userId,
            peer: entity.peer,
            msgId: entity.msgId,
        });
    }
    _raiseCastFail(entity, "InputUser");
}

/**
 Similar to :meth:`get_input_peer`, but for dialogs
 * @param dialog
 */

/*CONTEST
function getInputDialog(dialog) {
    try {
        if (dialog.SUBCLASS_OF_ID === unionId("InputDialogPeer")) {
            return dialog
        }
        if (dialog.SUBCLASS_OF_ID === unionId("InputPeer")) {
            return new Api.InputDialogPeer({ peer: dialog })
        }
    } catch (e) {
        _raiseCastFail(dialog, 'InputDialogPeer')
    }

    try {
        return new Api.InputDialogPeer(getInputPeer(dialog))
        // eslint-disable-next-line no-empty
    } catch (e) {

    }
    _raiseCastFail(dialog, 'InputDialogPeer')
}
*/
/**
 *  Similar to :meth:`get_input_peer`, but for input messages.
 */

export function getInputMessage(message: any): Api.InputMessageID {
    if (typeof message === "number") {
        return new Api.InputMessageID({ id: message });
    }
    if (message === undefined || message.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(message, "InputMessage");
    }
    if (message.SUBCLASS_OF_ID === unionId("InputMessage")) {

        return message;
    } else if (message.SUBCLASS_OF_ID === unionId("Message")) {

        return new Api.InputMessageID({ id: message.id });
    }
    _raiseCastFail(message, "InputMessage");
}

/**
 *  Similar to :meth:`get_input_peer`, but for input messages.
 */

export function getInputChatPhoto(photo: any): Api.TypeInputChatPhoto {
    if (photo === undefined || photo.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(photo, "InputChatPhoto");
    }
    if (photo.SUBCLASS_OF_ID === unionId("InputChatPhoto")) {

        return photo;
    } else if (photo.SUBCLASS_OF_ID === unionId("InputFile")) {

        return new Api.InputChatUploadedPhoto({
            file: photo,
        });
    }
    photo = getInputPhoto(photo);
    if (photo instanceof Api.InputPhoto) {
        return new Api.InputChatPhoto({
            id: photo,
        });
    } else if (photo instanceof Api.InputPhotoEmpty) {
        return new Api.InputChatPhotoEmpty();
    }
    _raiseCastFail(photo, "InputChatPhoto");
}

/**
 * Adds the JPG header and footer to a stripped image.
 * Ported from https://github.com/telegramdesktop/tdesktop/blob/bec39d89e19670eb436dc794a8f20b657cb87c71/Telegram/SourceFiles/ui/image/image.cpp#L225

 * @param stripped - the stripped image bytes
 * @returns the JPG image bytes
 */
export function strippedPhotoToJpg(stripped: Buffer): Buffer {
    // Note: Changes here should update _stripped_real_length
    if (stripped.length < 3 || stripped[0] !== 1) {
        return stripped;
    }
    const header = Buffer.from(JPEG_HEADER);
    header[164] = stripped[1];
    header[166] = stripped[2];
    return Buffer.concat([header, stripped.slice(3), JPEG_FOOTER]);
}

/*CONTEST
function getInputLocation(location) {
    try {
        if (!location.SUBCLASS_OF_ID) {
            throw new Error()
        }
        if (location.SUBCLASS_OF_ID === unionId("InputFileLocation")) {
            return {
                dcId: null,
                inputLocation: location
            }
        }
    } catch (e) {
        _raiseCastFail(location, 'InputFileLocation')
    }
    if (location instanceof Api.Message) {
        location = location.media
    }

    if (location instanceof Api.MessageMediaDocument) {
        location = location.document
    } else if (location instanceof Api.MessageMediaPhoto) {
        location = location.photo
    }

    if (location instanceof Api.Document) {
        return {
            dcId: location.dcId,
            inputLocation: new Api.InputDocumentFileLocation({
                id: location.id,
                accessHash: location.accessHash,
                fileReference: location.fileReference,
                thumbSize: '', // Presumably to download one of its thumbnails
            }),
        }
    } else if (location instanceof Api.Photo) {
        return {
            dcId: location.dcId,
            inputLocation: new Api.InputPhotoFileLocation({
                id: location.id,
                accessHash: location.accessHash,
                fileReference: location.fileReference,
                thumbSize: location.sizes[location.sizes.length - 1].type,
            }),
        }
    }

    if (location instanceof Api.FileLocationToBeDeprecated) {
        throw new Error('Unavailable location cannot be used as input')
    }
    _raiseCastFail(location, 'InputFileLocation')
}
*/
/**
 *  Similar to :meth:`get_input_peer`, but for photos
 */
export function getInputPhoto(photo: any): Api.TypeInputPhoto {
    if (photo.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(photo, "InputPhoto");
    }

    if (photo.SUBCLASS_OF_ID === unionId("InputPhoto")) {
        return photo;
    }

    if (photo instanceof Api.Message) {
        photo = photo.media;
    }
    if (
        photo instanceof Api.photos.Photo ||
        photo instanceof Api.MessageMediaPhoto
    ) {
        photo = photo.photo;
    }
    if (photo instanceof Api.Photo) {
        return new Api.InputPhoto({
            id: photo.id,
            accessHash: photo.accessHash,
            fileReference: photo.fileReference,
        });
    }
    if (photo instanceof Api.PhotoEmpty) {
        return new Api.InputPhotoEmpty();
    }
    if (photo instanceof Api.messages.ChatFull) {
        photo = photo.fullChat;
    }
    if (photo instanceof Api.ChannelFull) {
        return getInputPhoto(photo.chatPhoto);
    } else {
        if (photo instanceof Api.UserFull) {
            return getInputPhoto(photo.profilePhoto);
        } else {
            if (
                photo instanceof Api.Channel ||
                photo instanceof Api.Chat ||
                photo instanceof Api.User ||
                photo instanceof Api.Community
            ) {
                return getInputPhoto(photo.photo);
            }
        }
    }
    if (
        photo instanceof Api.UserEmpty ||
        photo instanceof Api.ChatEmpty ||
        photo instanceof Api.ChatForbidden ||
        photo instanceof Api.ChannelForbidden ||
        photo instanceof Api.CommunityForbidden
    ) {
        return new Api.InputPhotoEmpty();
    }
    _raiseCastFail(photo, "InputPhoto");
}

/**
 *  Similar to :meth:`get_input_peer`, but for documents
 */

export function getInputDocument(
    document: any
): Api.InputDocument | Api.InputDocumentEmpty {
    if (document.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(document, "InputDocument");
    }

    if (document.SUBCLASS_OF_ID === unionId("InputDocument")) {
        return document;
    }

    if (document instanceof Api.Document) {
        return new Api.InputDocument({
            id: document.id,
            accessHash: document.accessHash,
            fileReference: document.fileReference,
        });
    }
    if (document instanceof Api.DocumentEmpty) {
        return new Api.InputDocumentEmpty();
    }
    if (document instanceof Api.MessageMediaDocument) {
        return getInputDocument(document.document);
    }
    if (document instanceof Api.Message) {
        return getInputDocument(document.media);
    }
    _raiseCastFail(document, "InputDocument");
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

/**
 *  Returns `True` if the file has an audio mime type.
 */
export function isAudio(file: any): boolean {
    const ext = _getExtension(file);
    if (!ext) {
        const metadata = _getMetadata(file);
        return (metadata.get("mimeType") || "").startsWith("audio/");
    } else {
        file = "a" + ext;
        return (mime.getType(file) || "").startsWith("audio/");
    }
}

/**
 *  Returns `True` if the file has an image mime type.
 */
export function isImage(file: any): boolean {
    const ext = _getExtension(file).toLowerCase();
    return (
        ext.endsWith(".png") || ext.endsWith(".jpg") || ext.endsWith(".jpeg")
    );
}

export function getExtension(media: any): string {
    // Photos are always compressed as .jpg by Telegram

    try {
        getInputPhoto(media);
        return ".jpg";
    } catch (e) {}
    if (
        media instanceof Api.UserProfilePhoto ||
        media instanceof Api.ChatPhoto
    ) {
        return ".jpg";
    }

    if (media instanceof Api.MessageMediaDocument) {
        media = media.document;
    }
    if (
        media instanceof Api.Document ||
        media instanceof Api.WebDocument ||
        media instanceof Api.WebDocumentNoProxy
    ) {
        if (media.mimeType === "application/octet-stream") {
            // Octet stream are just bytes, which have no default extension
            return "";
        } else {
            return mime.getExtension(media.mimeType) || "";
        }
    }
    return "";
}

/**
 * Gets the extension for the given file, which can be either a
 * str or an ``open()``'ed file (which has a ``.name`` attribute).
 */
function _getExtension(file: any): string {
    if (typeof file === "string") {
        return "." + file.split(".").pop();
    } else if ("name" in file) {
        return _getExtension(file.name);
    } else {
        return getExtension(file);
    }
}

function _getMetadata(file: any): Map<string, string> {
    //TODO Return nothing for now until we find a better way
    return new Map<string, string>();
}

function isVideo(file: any): boolean {
    const ext = _getExtension(file);
    if (!ext) {
        const metadata = _getMetadata(file);
        if (metadata.has("mimeType")) {
            return metadata.get("mimeType")?.startsWith("video/") || false;
        } else {
            return false;
        }
    } else {
        file = "a" + ext;
        return (mime.getType(file) || "").startsWith("video/");
    }
}

/**
 Get a list of attributes for the given file and
 the mime type as a tuple ([attribute], mime_type).
 */
export function getAttributes(
    file: File | CustomFile | TypeInputFile | string,
    {
        attributes = null,
        mimeType = undefined,
        forceDocument = false,
        voiceNote = false,
        videoNote = false,
        supportsStreaming = false,
        thumb = null,
    }: GetAttributesParams
) {
    const name: string =
        typeof file == "string"
            ? file
            : "name" in file
            ? file.name || "unnamed"
            : "unnamed";
    if (mimeType === undefined) {
        mimeType = mime.getType(name) || "application/octet-stream";
    }
    const attrObj = new Map();
    attrObj.set(
        Api.DocumentAttributeFilename,
        new Api.DocumentAttributeFilename({
            fileName: name.split(/[\\/]/).pop() || "",
        })
    );
    if (isAudio(file)) {
        const m = _getMetadata(file);
        attrObj.set(
            Api.DocumentAttributeAudio,
            new Api.DocumentAttributeAudio({
                voice: voiceNote,
                title: m.has("title") ? m.get("title") : undefined,
                performer: m.has("author") ? m.get("author") : undefined,
                duration: Number.parseInt(m.get("duration") ?? "0"),
            })
        );
    }
    if (!forceDocument && isVideo(file)) {
        let doc;
        if (thumb) {
            const t_m = _getMetadata(thumb);
            const width = Number.parseInt(t_m?.get("width") || "1");
            const height = Number.parseInt(t_m?.get("height") || "1");
            doc = new Api.DocumentAttributeVideo({
                duration: 0,
                h: height,
                w: width,
                roundMessage: videoNote,
                supportsStreaming: supportsStreaming,
            });
        } else {
            const m = _getMetadata(file);
            doc = new Api.DocumentAttributeVideo({
                roundMessage: videoNote,
                w: Number.parseInt(m.get("width") ?? "1"),
                h: Number.parseInt(m.get("height") ?? "1"),
                duration: Number.parseInt(m.get("duration") ?? "0"),
                supportsStreaming: supportsStreaming,
            });
        }

        attrObj.set(Api.DocumentAttributeVideo, doc);
    }
    if (videoNote) {
        if (attrObj.has(Api.DocumentAttributeAudio)) {
            attrObj.get(Api.DocumentAttributeAudio).voice = true;
        } else {
            attrObj.set(
                Api.DocumentAttributeAudio,
                new Api.DocumentAttributeAudio({
                    duration: 0,
                    voice: true,
                })
            );
        }
    }
    /* Now override the attributes if any. As we have a dict of
    {cls: instance}, we can override any class with the list
     of attributes provided by the user easily.
    */
    if (attributes) {
        for (const a of attributes) {
            attrObj.set(a.constructor, a);
        }
    }

    return {
        attrs: Array.from(attrObj.values()) as Api.TypeDocumentAttribute[],
        mimeType: mimeType,
    };
}

/**
 *  Similar to :meth:`get_input_peer`, but for geo points
 */
export function getInputGeo(geo: any): Api.TypeInputGeoPoint {
    if (geo === undefined || geo.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(geo, "InputGeoPoint");
    }
    if (geo.SUBCLASS_OF_ID === unionId("InputGeoPoint")) {

        return geo;
    }

    if (geo instanceof Api.GeoPoint) {
        return new Api.InputGeoPoint({ lat: geo.lat, long: geo.long });
    }
    if (geo instanceof Api.GeoPointEmpty) {
        return new Api.InputGeoPointEmpty();
    }
    if (geo instanceof Api.MessageMediaGeo) {
        return getInputGeo(geo.geo);
    }
    if (geo instanceof Api.Message) {
        return getInputGeo(geo.media);
    }
    _raiseCastFail(geo, "InputGeoPoint");
}

export interface GetInputMediaInterface {
    isPhoto?: boolean;
    attributes?: Api.TypeDocumentAttribute[];
    forceDocument?: boolean;
    voiceNote?: boolean;
    videoNote?: boolean;
    supportsStreaming?: boolean;
    spoiler?: boolean;
    ttlSeconds?: number;
    videoCover?: Api.TypeInputPhoto;
    videoTimestamp?: number;
    nosoundVideo?: boolean;
}

/**
 *
 Similar to :meth:`get_input_peer`, but for media.

 If the media is :tl:`InputFile` and ``is_photo`` is known to be `True`,
 it will be treated as an :tl:`InputMediaUploadedPhoto`. Else, the rest
 of parameters will indicate how to treat it.
 * @param media - the media to convert
 * @param params - how to treat an uploaded file
 * @param params.isPhoto - whether it's a photo or not
 */
export function getInputMedia(
    media: any,
    {
        isPhoto = false,
        attributes = undefined,
        forceDocument = false,
        voiceNote = false,
        videoNote = false,
        supportsStreaming = false,
        spoiler = undefined,
        ttlSeconds = undefined,
        videoCover = undefined,
        videoTimestamp = undefined,
        nosoundVideo = undefined,
    }: GetInputMediaInterface = {}
): Api.TypeInputMedia {
    if (media.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(media, "InputMedia");
    }

    if (media.SUBCLASS_OF_ID === unionId("InputMedia")) {

        return media;
    } else {
        if (media.SUBCLASS_OF_ID === unionId("InputPhoto")) {

            return new Api.InputMediaPhoto({
                id: media,
                spoiler: spoiler,
                ttlSeconds: ttlSeconds,
            });
        } else {
            if (media.SUBCLASS_OF_ID === unionId("InputDocument")) {

                return new Api.InputMediaDocument({
                    id: media,
                    spoiler: spoiler,
                    ttlSeconds: ttlSeconds,
                    videoCover: videoCover,
                    videoTimestamp: videoTimestamp,
                });
            }
        }
    }

    if (media instanceof Api.MessageMediaPhoto) {
        return new Api.InputMediaPhoto({
            id: getInputPhoto(media.photo),
            spoiler: spoiler,
            ttlSeconds: ttlSeconds ?? media.ttlSeconds,
        });
    }
    if (
        media instanceof Api.Photo ||
        media instanceof Api.photos.Photo ||
        media instanceof Api.PhotoEmpty
    ) {
        return new Api.InputMediaPhoto({
            id: getInputPhoto(media),
            spoiler: spoiler,
            ttlSeconds: ttlSeconds,
        });
    }
    if (media instanceof Api.MessageMediaDocument) {
        return new Api.InputMediaDocument({
            id: getInputDocument(media.document),
            spoiler: spoiler,
            ttlSeconds: ttlSeconds ?? media.ttlSeconds,
            videoCover: videoCover,
            videoTimestamp: videoTimestamp,
        });
    }
    if (media instanceof Api.Document || media instanceof Api.DocumentEmpty) {
        return new Api.InputMediaDocument({
            id: getInputDocument(media),
            spoiler: spoiler,
            ttlSeconds: ttlSeconds,
            videoCover: videoCover,
            videoTimestamp: videoTimestamp,
        });
    }
    if (media instanceof Api.InputFile || media instanceof Api.InputFileBig) {
        if (isPhoto) {
            return new Api.InputMediaUploadedPhoto({
                file: media,
                spoiler: spoiler,
                ttlSeconds: ttlSeconds,
            });
        } else {
            const { attrs, mimeType } = getAttributes(media, {
                attributes: attributes,
                forceDocument: forceDocument,
                voiceNote: voiceNote,
                videoNote: videoNote,
                supportsStreaming: supportsStreaming,
            });
            return new Api.InputMediaUploadedDocument({
                file: media,
                mimeType: mimeType,
                attributes: attrs,
                forceFile: forceDocument,
                spoiler: spoiler,
                ttlSeconds: ttlSeconds,
                videoCover: videoCover,
                videoTimestamp: videoTimestamp,
                nosoundVideo: nosoundVideo,
            });
        }
    }
    if (media instanceof Api.MessageMediaGame) {
        return new Api.InputMediaGame({
            id: new Api.InputGameID({
                id: media.game.id,
                accessHash: media.game.accessHash,
            }),
        });
    }
    if (media instanceof Api.MessageMediaContact) {
        return new Api.InputMediaContact({
            phoneNumber: media.phoneNumber,
            firstName: media.firstName,
            lastName: media.lastName,
            vcard: "",
        });
    }
    if (media instanceof Api.MessageMediaGeo) {
        return new Api.InputMediaGeoPoint({ geoPoint: getInputGeo(media.geo) });
    }
    if (media instanceof Api.MessageMediaVenue) {
        return new Api.InputMediaVenue({
            geoPoint: getInputGeo(media.geo),
            title: media.title,
            address: media.address,
            provider: media.provider,
            venueId: media.venueId,
            venueType: "",
        });
    }
    if (media instanceof Api.MessageMediaDice) {
        return new Api.InputMediaDice({
            emoticon: media.emoticon,
        });
    }
    if (
        media instanceof Api.MessageMediaEmpty ||
        media instanceof Api.MessageMediaUnsupported ||
        media instanceof Api.ChatPhotoEmpty ||
        media instanceof Api.UserProfilePhotoEmpty ||
        media instanceof Api.ChatPhoto ||
        media instanceof Api.UserProfilePhoto
    ) {
        return new Api.InputMediaEmpty();
    }
    if (media instanceof Api.Message) {
        return getInputMedia(media.media, { isPhoto: isPhoto });
    }
    if (media instanceof Api.MessageMediaPoll) {
        let correctAnswers;
        if (media.poll.quiz) {
            if (!media.results.results) {
                throw new Error(
                    "Cannot cast unanswered quiz to any kind of InputMedia."
                );
            }

            correctAnswers = [];
            for (const r of media.results.results) {
                if (r.correct) {
                    correctAnswers.push(r.option as unknown as number);
                }
            }
        } else {
            correctAnswers = undefined;
        }

        const pollWithInputAnswers = new Api.Poll({
            id: media.poll.id,
            question: media.poll.question,
            answers: media.poll.answers.map((a) => {
                if (!(a instanceof Api.PollAnswer)) return a;
                return new Api.PollAnswer({
                    text: a.text,
                    option: a.option,
                    media: a.media
                        ? (getInputMedia(
                              a.media
                          ) as unknown as Api.TypeMessageMedia)
                        : undefined,
                    addedBy: a.addedBy,
                    date: a.date,
                });
            }),
            closed: media.poll.closed,
            publicVoters: media.poll.publicVoters,
            multipleChoice: media.poll.multipleChoice,
            quiz: media.poll.quiz,
            openAnswers: media.poll.openAnswers,
            revotingDisabled: media.poll.revotingDisabled,
            shuffleAnswers: media.poll.shuffleAnswers,
            hideResultsUntilClose: media.poll.hideResultsUntilClose,
            creator: media.poll.creator,
            closePeriod: media.poll.closePeriod,
            closeDate: media.poll.closeDate,
            hash: media.poll.hash,
        });
        
        return new Api.InputMediaPoll({
            poll: pollWithInputAnswers,
            correctAnswers: correctAnswers,
            solution: media.results.solution,
            solutionEntities: media.results.solutionEntities,
            attachedMedia: media.attachedMedia
                ? getInputMedia(media.attachedMedia)
                : undefined,
            solutionMedia: media.results.solutionMedia
                ? getInputMedia(media.results.solutionMedia)
                : undefined,
        });
    }
    if (media instanceof Api.Poll) {
        return new Api.InputMediaPoll({
            poll: media,
        });
    }
    _raiseCastFail(media, "InputMedia");
}

/**
 * Gets the appropriated part size when uploading or downloading files,
 * given an initial file size.
 * @param fileSize
 * @returns {Number}
 */
export function getAppropriatedPartSize(fileSize: bigInt.BigInteger) {
    if (fileSize.lesser(104857600)) {
        // 100MB
        return 128;
    }
    if (fileSize.lesser(786432000)) {
        // 750MB
        return 256;
    }
    return 512;
}

export function getPeer(peer: EntityLike | any) {
    if (!peer) {
        _raiseCastFail(peer, "undefined");
    }
    if (typeof peer === "string") {
        _raiseCastFail(peer, "peer");
    }
    if (typeof peer == "number" || typeof peer == "bigint") {
        peer = returnBigInt(peer);
    }
    try {
        if (bigInt.isInstance(peer)) {
            const res = resolveId(peer);
            if (res[1] === Api.PeerChannel) {
                return new Api.PeerChannel({ channelId: res[0] });
            } else if (res[1] === Api.PeerChat) {
                return new Api.PeerChat({ chatId: res[0] });
            } else {
                return new Api.PeerUser({ userId: res[0] });
            }
        }
        if (peer.SUBCLASS_OF_ID === undefined) {
            throw new Error();
        }
        if (peer.SUBCLASS_OF_ID === unionId("Peer")) {

            return peer;
        } else if (
            peer instanceof Api.contacts.ResolvedPeer ||
            peer instanceof Api.InputNotifyPeer ||
            peer instanceof Api.TopPeer ||
            peer instanceof Api.Dialog ||
            peer instanceof Api.DialogPeer
        ) {
            return peer.peer;
        } else if (peer instanceof Api.ChannelFull || peer instanceof Api.CommunityFull) {
            return new Api.PeerChannel({ channelId: peer.id });
        } else if (
            peer instanceof Api.DialogCommunity ||
            peer instanceof Api.DialogPeerCommunity ||
            peer instanceof Api.NotifyCommunity
        ) {
            return new Api.PeerChannel({ channelId: peer.communityId });
        } else if (
            peer instanceof Api.InputDialogPeerCommunity ||
            peer instanceof Api.InputNotifyCommunity
        ) {
            return getPeer(peer.community);
        }
        if (
            peer.SUBCLASS_OF_ID === unionId("ChatParticipant") ||
            peer.SUBCLASS_OF_ID === unionId("ChannelParticipant")
        ) {
            // ChatParticipant, ChannelParticipant
            if ("userId" in peer) {
                return new Api.PeerUser({ userId: peer.userId });
            }
        }
        peer = getInputPeer(peer, false, false);
        if (peer instanceof Api.InputPeerUser || peer instanceof Api.InputPeerUserFromMessage) {
            return new Api.PeerUser({ userId: peer.userId });
        } else if (peer instanceof Api.InputPeerChat) {
            return new Api.PeerChat({ chatId: peer.chatId });
        } else if (peer instanceof Api.InputPeerChannel || peer instanceof Api.InputPeerChannelFromMessage) {
            return new Api.PeerChannel({ channelId: peer.channelId });
        }
    } catch (e) {}
    _raiseCastFail(peer, "peer");
}

/**
 Convert the given peer into its marked ID by default.

 This "mark" comes from the "bot api" format, and with it the peer type
 can be identified back. User ID is left unmodified, chat ID is negated,
 and channel ID is added to 1000000000000 and negated:

 * ``userId``
 * ``-chatId``
 * ``-(1000000000000 + channelId)``

 The original ID and the peer type class can be returned with
 a call to :meth:`resolve_id(marked_id)`.
 * @param peer
 * @param addMark
 */
export function getPeerId(peer: EntityLike, addMark = true): string {
    if (typeof peer == "string" && parseID(peer)) {
        peer = returnBigInt(peer);
    }
    // First we assert it's a Peer TLObject, or early return for integers
    if (bigInt.isInstance(peer)) {
        const [id, kind] = resolveId(peer);
        if (!addMark) return id.toString();
        return kind === Api.PeerChannel ? markChannelId(id) : peer.toString();
    }
    if (peer instanceof Api.PeerUser || peer instanceof Api.InputPeerUser) return peer.userId.toString();
    if (peer instanceof Api.User) return peer.id.toString();
    // Tell the user to use their client to resolve InputPeerSelf if we got one
    if (peer instanceof Api.InputPeerSelf) {
        _raiseCastFail(peer, "int (you might want to use client.get_peer_id)");
    }

    if (peer instanceof Api.Channel) return formatChannelId(peer.id, addMark);
    if (!(peer instanceof Api.PeerChannel || peer instanceof Api.PeerChat)) {
        try {
            peer = getPeer(peer);
        } catch (e) {
            _raiseCastFail(peer, "int");
        }
    }
    if (peer instanceof Api.PeerUser) {
        return peer.userId.toString();
    } else if (peer instanceof Api.PeerChat) {
        const chatId = resolveId(returnBigInt(peer.chatId))[0];
        return addMark ? chatId.negate().toString() : chatId.toString();
    } else if (typeof peer == "object" && "channelId" in peer) {
        return formatChannelId(peer.channelId, addMark);
    }
    _raiseCastFail(peer, "int");
}

function formatChannelId(value: bigInt.BigInteger, addMark: boolean): string {
    const channelId = resolveId(returnBigInt(value))[0];
    return addMark ? markChannelId(channelId) : channelId.toString();
}

/** @hidden */
export function getMarkedId(peer: EntityLike): bigInt.BigInteger {
    return peer instanceof Api.PeerUser ? returnBigInt(peer.userId) : returnBigInt(getPeerId(peer));
}

const CHANNEL_ID_OFFSET = bigInt("1000000000000");
const MIN_MARKED_ID = bigInt("-4000000000000");
const LEGACY_CHANNEL_MARK = /^-100([1-9]\d*)$/;

function markChannelId(channelId: bigInt.BigInteger): string {
    return channelId.add(CHANNEL_ID_OFFSET).negate().toString();
}

/**
 * Given a marked ID, returns the original ID and its :tl:`Peer` type.
 * @param markedId
 */
export function resolveId(
    markedId: bigInt.BigInteger
): [
    bigInt.BigInteger,
    typeof Api.PeerUser | typeof Api.PeerChannel | typeof Api.PeerChat
] {
    if (markedId.greaterOrEquals(bigInt.zero)) {
        return [markedId, Api.PeerUser];
    }

    const id = markedId.negate();
    if (id.lesserOrEquals(CHANNEL_ID_OFFSET)) {
        return [id, Api.PeerChat];
    }
    const legacy = markedId.lesser(MIN_MARKED_ID) ? LEGACY_CHANNEL_MARK.exec(markedId.toString()) : null;
    return [legacy ? bigInt(legacy[1]) : id.minus(CHANNEL_ID_OFFSET), Api.PeerChannel];
}

/** @hidden */
export function isPosted(message: { isScheduled?: boolean; quickReplyShortcutId?: number }): boolean {
    return !message.isScheduled && !message.quickReplyShortcutId;
}

/**
 * returns an entity pair
 * @param entityId
 * @param entities
 * @param cache
 * @param getInputPeer
 * @returns {{inputEntity: *, entity: *}}
 * @private
 */

/*CONTEST

export function  _getEntityPair(entityId, entities, cache, getInputPeer = getInputPeer) {
    const entity = entities.get(entityId)
    let inputEntity = cache[entityId]
    if (inputEntity === undefined) {
        try {
            inputEntity = getInputPeer(inputEntity)
        } catch (e) {
            inputEntity = null
        }
    }
    return {
        entity,
        inputEntity
    }
}
*/

export function getMessageId(
    message: number | Api.TypeMessage | MessageIDLike | undefined
): number | undefined {
    if (!message) {
        return undefined;
    } else if (typeof message === "number") {
        return message;
    } else if (message.SUBCLASS_OF_ID === unionId("Message") || "id" in message) {
        const { id, isScheduled } = message as Api.Message;
        if (isPosted(message as Api.Message)) return id;
        throw new Error(`Message ${id} ${isScheduled ? "is scheduled, it is not in the chat yet" : "belongs to a quick reply, it is not in a chat"}`);
    } else {
        throw new Error(`Invalid message type: ${message.constructor.name}`);
    }
}

/** @hidden */
export function getReplyId(message: MessageIDLike | undefined, shortcut: unknown): number | undefined {
    const { id, quickReplyShortcutId } = (message ?? {}) as Api.Message;
    return shortcut && quickReplyShortcutId ? id : getMessageId(message);
}

/**
 * Parses the given phone, or returns `undefined` if it's invalid.
 * @param phone
 */
export function parsePhone(phone: string) {
    phone = phone.toString().replace(/[()\s-]/gm, "");
    if (phone.startsWith("+") && phone.split("+").length - 1 == 1) {
        return !isNaN(Number(phone)) ? phone.replace("+", "") : undefined;
    }
}

/**
 * Parses a string ID into a big int
 * @param id
 */
export function parseID(id: string) {
    const isValid = /^(-?[0-9][0-9]*)$/.test(id);

    return isValid ? bigInt(id) : undefined;
}

/**
 * Parses a Telegram invite link and extracts the hash.
 * Supports formats like:
 * - https://t.me/joinchat/HASH
 * - https://t.me/+HASH
 * - tg://join?invite=HASH
 * @param link The invite link
 * @returns The invite hash, or undefined if not a valid invite link
 */
export function resolveInviteLink(link: string): string | undefined {
    if (!link) {
        return undefined;
    }

    link = link.trim();

    const tmeMatch = link.match(
        /(?:https?:\/\/)?(?:www\.)?(?:telegram\.(?:me|dog)|t\.me)\/(?:joinchat\/|\+)([a-zA-Z0-9_-]+)/i
    );
    if (tmeMatch) {
        return tmeMatch[1];
    }

    const tgMatch = link.match(/tg:\/\/join\?invite=([a-zA-Z0-9_-]+)/i);
    if (tgMatch) {
        return tgMatch[1];
    }

    return undefined;
}

/**
 Parses the given username or channel access hash, given
 a string, username or URL. Returns a tuple consisting of
 both the stripped, lowercase username and whether it is
 a joinchat/ hash (in which case is not lowercase'd).

 Returns ``(undefined, false)`` if the ``username`` or link is not valid.

 * @param username {string}
 */

export function parseUsername(
    username: string
):
    | { username: string; isInvite: true }
    | { username?: string; isInvite: false } {
    username = username.trim();
    const m = username.match(USERNAME_RE) || username.match(TG_JOIN_RE);
    if (m) {
        username = username.replace(m[0], "");
        if (m[1]) {
            return {
                username: username,
                isInvite: true,
            };
        } else {
            username = rtrim(username, "/");
        }
    }
    if (username.match(VALID_USERNAME_RE)) {
        return {
            username: username.toLowerCase(),
            isInvite: false,
        };
    } else {
        return {
            username: undefined,
            isInvite: false,
        };
    }
}

export function rtrim(s: string, mask: string) {
    while (~mask.indexOf(s[s.length - 1])) {
        s = s.slice(0, -1);
    }
    return s;
}

/**
 * Gets the display name for the given :tl:`User`,
 :tl:`Chat` or :tl:`Channel`. Returns an empty string otherwise
 * @param entity
 */
export function getDisplayName(entity: EntityLike) {
    if (entity instanceof Api.User) {
        if (entity.lastName && entity.firstName) {
            return `${entity.firstName} ${entity.lastName}`;
        } else if (entity.firstName) {
            return entity.firstName;
        } else if (entity.lastName) {
            return entity.lastName;
        } else {
            return "";
        }
    } else if (
        entity instanceof Api.Chat ||
        entity instanceof Api.Channel ||
        entity instanceof Api.Community ||
        entity instanceof Api.CommunityForbidden
    ) {
        return entity.title;
    }
    return "";
}

/**
 * Returns `True` if the file is a GIF.
 */
export function isGif(file: any): boolean {
    const ext = _getExtension(file).toLowerCase();
    if (ext === ".gif") {
        return true;
    }
    const metadata = _getMetadata(file);
    return (metadata.get("mimeType") || "") === "image/gif";
}

/**
 * Encodes the given array of 5-bit values into a waveform bytestring.
 * Used for voice message waveforms.
 * @param waveform Array of numbers (0-31, 5 bits each)
 * @returns Buffer with encoded waveform
 */
export function encodeWaveform(waveform: number[]): Buffer {
    const bitCount = waveform.length * 5;
    const byteCount = Math.floor((bitCount + 7) / 8);
    const result = Buffer.alloc(byteCount);

    let bitPos = 0;
    for (const value of waveform) {
        const bytePos = Math.floor(bitPos / 8);
        const shift = bitPos % 8;

        result[bytePos] |= (value & 0x1f) << shift;
        if (shift > 3 && bytePos + 1 < byteCount) {
            result[bytePos + 1] |= (value & 0x1f) >> (8 - shift);
        }
        bitPos += 5;
    }

    return result;
}

/**
 * Decodes a waveform bytestring into an array of 5-bit values.
 * @param waveform Buffer with encoded waveform
 * @param valueCount Number of values to decode (default: calculated from buffer size)
 * @returns Array of numbers (0-31)
 */
export function decodeWaveform(
    waveform: Buffer,
    valueCount?: number
): number[] {
    if (!waveform || waveform.length === 0) {
        return [];
    }

    const bitCount = waveform.length * 8;
    const count = valueCount ?? Math.floor(bitCount / 5);
    const result: number[] = [];

    let bitPos = 0;
    for (let i = 0; i < count; i++) {
        const bytePos = Math.floor(bitPos / 8);
        const shift = bitPos % 8;

        let value = (waveform[bytePos] >> shift) & 0x1f;
        if (shift > 3 && bytePos + 1 < waveform.length) {
            value |= (waveform[bytePos + 1] << (8 - shift)) & 0x1f;
        }
        result.push(value);
        bitPos += 5;
    }

    return result;
}

/**
 * Splits a message text while preserving formatting entities.
 * Useful for sending messages that exceed Telegram's character limit.
 * @param text The text to split
 * @param entities The formatting entities
 * @param limit Maximum length per chunk (default: 4096)
 * @returns Array of [text, entities] tuples
 */
export function splitText(
    text: string,
    entities: Api.TypeMessageEntity[] = [],
    limit: number = 4096
): [string, Api.TypeMessageEntity[]][] {
    if (text.length <= limit) {
        return [[text, entities]];
    }

    const result: [string, Api.TypeMessageEntity[]][] = [];
    let offset = 0;

    while (offset < text.length) {
        let end = Math.min(offset + limit, text.length);

        if (end < text.length) {
            const newlinePos = text.lastIndexOf("\n", end);
            const spacePos = text.lastIndexOf(" ", end);

            if (newlinePos > offset + limit / 2) {
                end = newlinePos + 1;
            } else if (spacePos > offset + limit / 2) {
                end = spacePos + 1;
            }
        }

        const chunk = text.slice(offset, end);
        const chunkEntities: Api.TypeMessageEntity[] = [];

        for (const entity of entities) {
            const entityEnd = entity.offset + entity.length;

            if (entityEnd <= offset) {
                continue;
            }
            if (entity.offset >= end) {
                continue;
            }

            const newOffset = Math.max(0, entity.offset - offset);
            const newLength = Math.min(
                entity.length,
                end - offset - newOffset,
                entityEnd - offset - newOffset
            );

            if (newLength > 0) {
                const clonedEntity = Object.assign(
                    Object.create(Object.getPrototypeOf(entity)),
                    entity,
                    { offset: newOffset, length: newLength }
                );
                chunkEntities.push(clonedEntity);
            }
        }

        result.push([chunk, chunkEntities]);
        offset = end;
    }

    return result;
}

/**
 * Similar to getInputPeer, but for InputDialogPeer.
 * @param dialog The dialog to convert
 */
export function getInputDialog(dialog: any): Api.TypeInputDialogPeer {
    if (dialog.inputDialog) return dialog.inputDialog;
    if (dialog.SUBCLASS_OF_ID === undefined) {
        _raiseCastFail(dialog, "InputDialogPeer");
    }
    if (dialog.SUBCLASS_OF_ID === unionId("InputDialogPeer")) {
        return dialog;
    }
    if (dialog instanceof Api.Community || dialog instanceof Api.CommunityForbidden) {
        return new Api.InputDialogPeerCommunity({
            community: getInputChannel(getInputPeer(dialog)),
        });
    }
    if (dialog.SUBCLASS_OF_ID === unionId("InputPeer")) {
        return new Api.InputDialogPeer({ peer: dialog });
    }

    try {
        return new Api.InputDialogPeer({ peer: getInputPeer(dialog) });
    } catch (e) {
        _raiseCastFail(dialog, "InputDialogPeer");
    }
}

// Bot File ID constants
const FILE_REFERENCE_FLAG = 0x01000000;
const WEB_LOCATION_FLAG = 0x02000000;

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
}

function _rleDecodeFileId(data: Buffer): Buffer {
    const result: number[] = [];
    let i = 0;
    while (i < data.length) {
        if (data[i] === 0x00 && i + 1 < data.length) {
            const count = data[i + 1];
            for (let j = 0; j < count; j++) {
                result.push(0x00);
            }
            i += 2;
        } else {
            result.push(data[i]);
            i += 1;
        }
    }
    return Buffer.from(result);
}

function _rleEncodeFileId(data: Buffer): Buffer {
    const result: number[] = [];
    let i = 0;
    while (i < data.length) {
        if (data[i] === 0x00) {
            let count = 0;
            while (i < data.length && data[i] === 0x00 && count < 255) {
                count++;
                i++;
            }
            result.push(0x00, count);
        } else {
            result.push(data[i]);
            i++;
        }
    }
    return Buffer.from(result);
}

/**
 * Decodes a bot API file_id into the corresponding InputDocument/InputPhoto.
 * @param fileId The bot API file_id string
 * @returns InputDocument, InputPhoto, or undefined if decoding fails
 */
export function resolveBotFileId(
    fileId: string
): Api.InputDocument | Api.InputPhoto | undefined {
    try {
        const data = Buffer.from(
            fileId.replace(/-/g, "+").replace(/_/g, "/"),
            "base64"
        );

        if (data.length < 8) {
            return undefined;
        }

        const decoded = _rleDecodeFileId(data);
        if (!decoded || decoded.length < 8) {
            return undefined;
        }

        let offset = 0;

        const fileType = decoded.readUInt32LE(offset);
        offset += 4;

        offset += 4; // dcId (not used)

        const hasFileReference = (fileType & FILE_REFERENCE_FLAG) !== 0;
        const hasWebLocation = (fileType & WEB_LOCATION_FLAG) !== 0;
        const actualFileType = fileType & 0x00ffffff;

        if (hasWebLocation) {
            return undefined;
        }

        let fileReference = Buffer.alloc(0);
        if (hasFileReference && offset < decoded.length) {
            const refLength = decoded[offset];
            offset += 1;
            if (offset + refLength <= decoded.length) {
                fileReference = Buffer.from(decoded.subarray(offset, offset + refLength));
                offset += refLength;
            }
        }

        if (offset + 16 > decoded.length) {
            return undefined;
        }

        const id = decoded.readBigInt64LE(offset);
        offset += 8;

        const accessHash = decoded.readBigInt64LE(offset);

        if (actualFileType === BotFileType.Photo || actualFileType === BotFileType.ProfilePhoto) {
            return new Api.InputPhoto({
                id: bigInt(id),
                accessHash: bigInt(accessHash),
                fileReference: fileReference,
            });
        } else {
            return new Api.InputDocument({
                id: bigInt(id),
                accessHash: bigInt(accessHash),
                fileReference: fileReference,
            });
        }
    } catch (e) {
        return undefined;
    }
}

/**
 * Encodes a document or photo into a bot API file_id.
 * @param media The media object (Document, Photo, etc.)
 * @returns The encoded file_id string, or undefined if encoding fails
 */
export function packBotFileId(
    media: Api.Document | Api.Photo | Api.TypeInputDocument | Api.TypeInputPhoto
): string | undefined {
    try {
        let id: bigInt.BigInteger;
        let accessHash: bigInt.BigInteger;
        let fileReference = Buffer.alloc(0);
        let fileType: BotFileType;
        let dcId = 0;

        if (media instanceof Api.Document) {
            id = media.id;
            accessHash = media.accessHash;
            fileReference = Buffer.from(media.fileReference);
            dcId = media.dcId;

            if (media.mimeType === "audio/ogg") {
                fileType = BotFileType.Voice;
            } else if (media.mimeType?.startsWith("audio/")) {
                fileType = BotFileType.Audio;
            } else if (media.mimeType?.startsWith("video/")) {
                const isVideoNote = media.attributes?.some(
                    (a) => a instanceof Api.DocumentAttributeVideo && a.roundMessage
                );
                fileType = isVideoNote ? BotFileType.VideoNote : BotFileType.Video;
            } else if (media.mimeType === "application/x-tgsticker" || media.mimeType === "image/webp") {
                fileType = BotFileType.Sticker;
            } else if (media.mimeType === "video/mp4" || media.mimeType === "image/gif") {
                fileType = BotFileType.Animation;
            } else {
                fileType = BotFileType.Document;
            }
        } else if (media instanceof Api.Photo) {
            id = media.id;
            accessHash = media.accessHash;
            fileReference = Buffer.from(media.fileReference);
            dcId = media.dcId;
            fileType = BotFileType.Photo;
        } else if (media instanceof Api.InputDocument) {
            id = media.id;
            accessHash = media.accessHash;
            fileReference = media.fileReference ? Buffer.from(media.fileReference) : Buffer.alloc(0);
            fileType = BotFileType.Document;
        } else if (media instanceof Api.InputPhoto) {
            id = media.id;
            accessHash = media.accessHash;
            fileReference = media.fileReference ? Buffer.from(media.fileReference) : Buffer.alloc(0);
            fileType = BotFileType.Photo;
        } else {
            return undefined;
        }

        const hasFileRef = fileReference.length > 0;
        const typeWithFlags = fileType | (hasFileRef ? FILE_REFERENCE_FLAG : 0);

        const bufferSize = 4 + 4 + (hasFileRef ? 1 + fileReference.length : 0) + 8 + 8;
        const buffer = Buffer.alloc(bufferSize);
        let offset = 0;

        buffer.writeUInt32LE(typeWithFlags, offset);
        offset += 4;

        buffer.writeUInt32LE(dcId, offset);
        offset += 4;

        if (hasFileRef) {
            buffer.writeUInt8(fileReference.length, offset);
            offset += 1;
            fileReference.copy(buffer, offset);
            offset += fileReference.length;
        }

        buffer.writeBigInt64LE(toNativeBigInt(id), offset);
        offset += 8;

        buffer.writeBigInt64LE(toNativeBigInt(accessHash), offset);

        const encoded = _rleEncodeFileId(buffer);
        return encoded
            .toString("base64")
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");
    } catch (e) {
        return undefined;
    }
}

/**
 * check if a given item is an array like or not
 * @param item
 * @returns {boolean}
 */

/*CONTEST
Duplicate ?
export function  isListLike(item) {
    return (
        Array.isArray(item) ||
        (!!item &&
            typeof item === 'object' &&
            typeof (item.length) === 'number' &&
            (item.length === 0 ||
                (item.length > 0 &&
                    (item.length - 1) in item)
            )
        )
    )
}
*/
