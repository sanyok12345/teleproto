import { EntityLike } from "../../../define";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";

export async function refreshFileLocation(
    client: TelegramClient,
    location: Api.TypeInputFileLocation,
    [chat, id]: [EntityLike, number]
): Promise<Api.TypeInputFileLocation | undefined> {
    const [message] = await client.getMessages(chat, { ids: id });
    const media = (message?.media instanceof Api.MessageMediaWebPage ? message.media.webpage : message?.media) as { document?: object; photo?: object } | undefined;
    if (location instanceof Api.InputDocumentFileLocation || location instanceof Api.InputPhotoFileLocation) {
        const files = [media?.document, media?.photo].filter((file) => file instanceof Api.Document || file instanceof Api.Photo);
        const fresh = files.find((file) => location.id.equals(file.id));
        if (!fresh) return undefined;
        const Location = location.constructor as new (args: object) => Api.TypeInputFileLocation;
        return new Location({ ...location.originalArgs, fileReference: fresh.fileReference });
    }
    return undefined;
}
