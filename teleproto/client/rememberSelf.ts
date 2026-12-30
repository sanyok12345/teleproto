import type { Api } from "../tl";
import { getInputPeer } from "../Utils";
import type { TelegramClient } from "./TelegramClient";

export function rememberSignedIn(client: TelegramClient, self: Api.User): void {
    const previous = client._selfInputPeer?.userId;
    if (previous && !previous.equals(self.id)) {
        client.updateManager.reset();
        client._entityCache.clear();
    }
    rememberSelf(client, self);
}

export function rememberSelf(client: TelegramClient, self: Api.User): void {
    client._bot = self.bot;
    client._premium = !!self.premium;
    client._selfInputPeer = getInputPeer(self, false) as Api.InputPeerUser;
}
