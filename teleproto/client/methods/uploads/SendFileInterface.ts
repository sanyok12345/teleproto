import { EntityLike, FileLike, MarkupLike, MessageIDLike } from "../../../define";
import { Api } from "../../../tl";
import type { OnProgress } from "./uploadFile";
import type { BigInteger } from "big-integer";

/** Parameters for {@link TelegramClient.sendFile}. */
export interface SendFileInterface {
    /**
     * What to send:
     * - a path on the disk, whose file name is used
     * - a Buffer, with the file name in a `name` property of its own
     * - a direct URL, Telegram downloads the file itself
     * - the media of another message
     * - a file uploaded with {@link TelegramClient.uploadFile}
     * - any {@link Api.TypeInputMedia}, for example {@link Api.InputMediaDice}
     * - a list of these, sent as an album
     */
    file: FileLike | FileLike[];
    /** The caption, or a list of captions for an album. */
    caption?: string | string[];
    /** Send the file as a document, even if its name ends like the name of an image or a video. */
    forceDocument?: boolean;
    /** Has no effect: the size is taken from the file. */
    fileSize?: number;
    /** Whether the existing draft should be cleared or not. */
    clearDraft?: boolean;
    /** Called with 0 at the start and after each uploaded part. Set `isCanceled` on it to stop the upload. */
    progressCallback?: OnProgress;
    /** Same as `replyTo` from {@link TelegramClient.sendMessage}. Also accepts a raw {@link Api.TypeInputReplyTo} for full control (stories, monoforums, todo items). */
    replyTo?: MessageIDLike | Api.TypeInputReplyTo;
    /** Quoted part of the message being replied to. Requires `replyTo`. */
    quoteText?: string;
    /** Formatting entities of the quote. Offsets are relative to `quoteText`. */
    quoteEntities?: Api.TypeMessageEntity[];
    /** Offset of the quote within the original message (UTF-16 code units). */
    quoteOffset?: number;
    /** Chat where the quoted message was sent, for quoting messages from other chats. */
    replyToPeerId?: EntityLike;
    /** Attributes that override the inferred ones, like {@link Api.DocumentAttributeFilename}. An album takes a list for each file. */
    attributes?: Api.TypeDocumentAttribute[] | Api.TypeDocumentAttribute[][];
    /**
     * JPEG thumbnail of a document. Telegram ignores other formats, and pictures that are larger than about 20 KB or 320×320 pixels.
     * It also needs to know the dimensions of the media itself: pass them in `attributes` as {@link Api.DocumentAttributeVideo}.
     */
    thumb?: FileLike;
    /** If true the audio will be sent as a voice note. */
    voiceNote?: boolean;
    /** If true the video will be sent as a video note, also known as a round video message. */
    videoNote?: boolean;
    /**
     * Whether the video can be watched while it loads. Telegram supports this for formats like MP4, not for AVI or MKV:
     * convert these to MP4 first, or sending fails with `VIDEO_CONTENT_TYPE_INVALID`.
     */
    supportsStreaming?: boolean;
    /** See {@link TelegramClient.parseMode} for the allowed values. Markdown is used by default. */
    parseMode?: any;
    /** A list of message formatting entities. When provided, the parseMode is ignored. */
    formattingEntities?: Api.TypeMessageEntity[];
    /** Send the message without notifying people. Defaults to false. */
    silent?: boolean;
    /** When Telegram has to send the file, as a Unix time in seconds. Left out, it is sent at once. */
    scheduleDate?: number;
    /** For bots: a button, a row of buttons or a list of rows to show with the message. A ready {@link Api.TypeReplyMarkup} works too. */
    buttons?: MarkupLike;
    /** Same as `workers` of {@link UploadFileParams}: a limit, leave it out for full speed. */
    workers?: number;
    noforwards?: boolean;
    /**
     * Comments on this message of a broadcast channel: the file is sent to the linked group. Takes precedence over `replyTo`.
     * Fails with `MSG_ID_INVALID` if the channel has no linked group.
     */
    commentTo?: number | Api.Message;
    /** The thread to send the file to. */
    topMsgId?: number | Api.Message;
    /** Send the file as a specific entity (channel/user). */
    sendAs?: EntityLike;
    /** Message effect ID (animation/visual effect). */
    effect?: BigInteger;
    /** If true, media will be shown below the text instead of above. */
    invertMedia?: boolean;
    /** Send this message as a background message. */
    background?: boolean;
    /** Whether the order of the user's sticker sets should be updated when a sticker is sent. */
    updateStickersetsOrder?: boolean;
    /** Bots only: if set, allows sending up to 1000 messages per second past the flood limits, at a Stars cost. */
    allowPaidFloodskip?: boolean;
    /** Stars to pay for sending a paid message, when the recipient charges for messages. */
    allowPaidStars?: BigInteger;
    /** Repeat period (in seconds) for recurring scheduled messages. Requires `scheduleDate`. */
    scheduleRepeatPeriod?: number;
    /** Add the message to a quick-reply shortcut instead of sending it. A shortcut name, shortcut ID, or a raw {@link Api.TypeInputQuickReplyShortcut}. */
    quickReplyShortcut?: string | number | Api.TypeInputQuickReplyShortcut;
    /** Suggested-post metadata for direct-messages channels. */
    suggestedPost?: Api.TypeSuggestedPost;
    /** Mark the media as spoiler (blurred until tapped). */
    spoiler?: boolean;
    /** Self-destruct timer for the media, in seconds. */
    ttlSeconds?: number;
    /** If true, the uploaded video has no sound (sent as a silent video). */
    nosoundVideo?: boolean;
    /** Custom cover photo for the video. */
    videoCover?: Api.TypeInputPhoto;
    /** Start playback timestamp of the video, in seconds. */
    videoTimestamp?: number;
}
