import bigInt = require("big-integer");
import { castError } from "../errors/castError";
import { unionId } from "../Helpers";
import { Api } from "../tl/api";
import { _photoSizeByteCount } from "./photoSizes";

function fileInside(source: unknown): unknown {
    const media = source instanceof Api.Message ? source.media : source;
    if (media instanceof Api.MessageMediaDocument) return media.document;
    return media instanceof Api.MessageMediaPhoto ? media.photo : media;
}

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
    if (!fileLocation?.SUBCLASS_OF_ID) throw castError(fileLocation, "InputFileLocation");
    if (fileLocation.SUBCLASS_OF_ID === unionId("InputFileLocation")) {
        return { dcId: undefined, location: fileLocation as Api.TypeInputFileLocation, size: undefined };
    }
    const file = fileInside(fileLocation);
    if (file instanceof Api.Document) {
        const { dcId, id, accessHash, fileReference, size } = file;
        return { dcId, location: new Api.InputDocumentFileLocation({ id, accessHash, fileReference, thumbSize: "" }), size };
    }
    if (file instanceof Api.Photo) {
        const { dcId, id, accessHash, fileReference, sizes } = file;
        const lastSize = sizes[sizes.length - 1];
        return {
            dcId,
            location: new Api.InputPhotoFileLocation({ id, accessHash, fileReference, thumbSize: lastSize.type }),
            size: bigInt(_photoSizeByteCount(lastSize) || 0),
        };
    }
    throw castError(fileLocation, "InputFileLocation");
}

/** Similar to {@link getInputPeer}, but for chat photos. */
export function getInputChatPhoto(photo: any): Api.TypeInputChatPhoto {
    if (photo === undefined || photo.SUBCLASS_OF_ID === undefined) throw castError(photo, "InputChatPhoto");
    if (photo.SUBCLASS_OF_ID === unionId("InputChatPhoto")) return photo;
    if (photo.SUBCLASS_OF_ID === unionId("InputFile")) return new Api.InputChatUploadedPhoto({ file: photo });
    const id = getInputPhoto(photo);
    if (id instanceof Api.InputPhoto) return new Api.InputChatPhoto({ id });
    if (id instanceof Api.InputPhotoEmpty) return new Api.InputChatPhotoEmpty();
    throw castError(id, "InputChatPhoto");
}

function photoInside(source: unknown): unknown {
    const media = source instanceof Api.Message ? source.media : source;
    return media instanceof Api.photos.Photo || media instanceof Api.MessageMediaPhoto ? media.photo : media;
}

/** Similar to {@link getInputPeer}, but for photos. */
export function getInputPhoto(photo: any): Api.TypeInputPhoto {
    if (photo.SUBCLASS_OF_ID === unionId("InputPhoto")) return photo;
    const inside = photoInside(photo);
    if (inside instanceof Api.Photo) {
        const { id, accessHash, fileReference } = inside;
        return new Api.InputPhoto({ id, accessHash, fileReference });
    }
    if (inside instanceof Api.PhotoEmpty) return new Api.InputPhotoEmpty();
    const owner = inside instanceof Api.messages.ChatFull ? inside.fullChat : inside;
    if (owner instanceof Api.ChannelFull) return getInputPhoto(owner.chatPhoto);
    if (owner instanceof Api.UserFull) return getInputPhoto(owner.profilePhoto);
    if (owner instanceof Api.Channel || owner instanceof Api.Chat || owner instanceof Api.User || owner instanceof Api.Community) {
        return getInputPhoto(owner.photo);
    }
    if (
        owner instanceof Api.UserEmpty ||
        owner instanceof Api.ChatEmpty ||
        owner instanceof Api.ChatForbidden ||
        owner instanceof Api.ChannelForbidden ||
        owner instanceof Api.CommunityForbidden
    ) {
        return new Api.InputPhotoEmpty();
    }
    throw castError(owner, "InputPhoto");
}

/** Similar to {@link getInputPeer}, but for documents. */
export function getInputDocument(document: any): Api.InputDocument | Api.InputDocumentEmpty {
    if (document.SUBCLASS_OF_ID === unionId("InputDocument")) return document;
    if (document instanceof Api.Document) {
        const { id, accessHash, fileReference } = document;
        return new Api.InputDocument({ id, accessHash, fileReference });
    }
    if (document instanceof Api.DocumentEmpty) return new Api.InputDocumentEmpty();
    if (document instanceof Api.MessageMediaDocument) return getInputDocument(document.document);
    if (document instanceof Api.Message) return getInputDocument(document.media);
    throw castError(document, "InputDocument");
}
