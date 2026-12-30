import type { EntityLike } from "../../../define";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";

const CHAT_ACTIONS = {
    typing: () => new Api.SendMessageTypingAction(),
    contact: () => new Api.SendMessageChooseContactAction(),
    game: () => new Api.SendMessageGamePlayAction(),
    location: () => new Api.SendMessageGeoLocationAction(),

    "record-audio": () => new Api.SendMessageRecordAudioAction(),
    "record-voice": () => new Api.SendMessageRecordAudioAction(),
    "record-round": () => new Api.SendMessageRecordRoundAction(),
    "record-video": () => new Api.SendMessageRecordVideoAction(),

    audio: () => new Api.SendMessageUploadAudioAction({ progress: 1 }),
    voice: () => new Api.SendMessageUploadAudioAction({ progress: 1 }),
    song: () => new Api.SendMessageUploadAudioAction({ progress: 1 }),
    round: () => new Api.SendMessageUploadRoundAction({ progress: 1 }),
    video: () => new Api.SendMessageUploadVideoAction({ progress: 1 }),

    photo: () => new Api.SendMessageUploadPhotoAction({ progress: 1 }),
    document: () => new Api.SendMessageUploadDocumentAction({ progress: 1 }),
    file: () => new Api.SendMessageUploadDocumentAction({ progress: 1 }),

    cancel: () => new Api.SendMessageCancelAction(),
};

/** Chat action names accepted by {@link TelegramClient.setTyping}. */
export type ChatActionType = keyof typeof CHAT_ACTIONS;

/** @hidden */
export async function setTyping(
    client: TelegramClient,
    entity: EntityLike,
    action: ChatActionType | Api.TypeSendMessageAction = "typing",
    params: { topMsgId?: number } = {}
): Promise<boolean> {
    const peer = await client.getInputEntity(entity);
    const resolved = typeof action === "string" ? CHAT_ACTIONS[action]?.() : action;
    if (!resolved) throw new Error(`Unknown chat action: ${action}`);
    return client.invoke(
        new Api.messages.SetTyping({
            peer: peer,
            action: resolved,
            topMsgId: params.topMsgId,
        })
    );
}
