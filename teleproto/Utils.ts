import type bigInt from "big-integer";

export { _getEntityPair, findInputPeer, getInputChannel, getInputDialog, getInputPeer, getInputUser } from "./peers/inputPeers";
export { getMarkedId, getPeer, getPeerId, parseID, resolveId } from "./peers/peerIds";
export { getDisplayName, parsePhone, parseUsername, resolveInviteLink, rtrim } from "./peers/peerNames";
export { getInputMessage, getMessageId, getReplyId, isPosted } from "./messages/messageIds";
export { getInnerText, splitText } from "./messages/messageText";
export { getInputGeo, getInputMedia, type GetInputMediaInterface } from "./media/inputMedia";
export { getFileInfo, getInputChatPhoto, getInputDocument, getInputPhoto } from "./media/inputFiles";
export { getAttributes, getExtension, isAudio, isGif, isImage } from "./media/fileTypes";
export { packBotFileId, resolveBotFileId } from "./media/fileIds";
export { _photoSizeByteCount, strippedPhotoToJpg } from "./media/photoSizes";
export { decodeWaveform, encodeWaveform } from "./media/waveform";

const MEGABYTE = 1024 * 1024;

/**
 * Splits the given array into chunks of the specified size,
 * which is 100 by default since that's what Telegram uses the most.
 */
export function* chunks<T>(arr: T[], size = 100): Generator<T[]> {
    for (let i = 0; i < arr.length; i += size) {
        yield arr.slice(i, i + size);
    }
}

/** Returns the appropriate size of the parts, in KiB, to upload or download a file of `fileSize` bytes in. */
export function getAppropriatedPartSize(fileSize: bigInt.BigInteger) {
    if (fileSize.lesser(100 * MEGABYTE)) return 128;
    return fileSize.lesser(750 * MEGABYTE) ? 256 : 512;
}
