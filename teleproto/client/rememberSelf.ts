import { collectEntities } from "../entityCache";
import { Api } from "../tl";
import { getInputPeer } from "../Utils";
import type { TelegramClient } from "./TelegramClient";

export function rememberSignedIn(client: TelegramClient, self: Api.User): void {
    const previous = client._selfInputPeer?.userId;
    if (previous && !previous.equals(self.id)) {
        client.updateManager.reset();
        client._entityCache.clear();
    }
    rememberSelf(client, self);
    client._network.logins.renewAll();
    void client._reloadConfig();
}

export function rememberSelf(client: TelegramClient, self: Api.User): void {
    client._bot = !!self.bot;
    client._selfInputPeer = getInputPeer(self, false) as Api.InputPeerUser;
    rememberPremium(client, !!self.premium);
    if (client._config && !client._appConfig) client._settings.askForAppConfig();
}

export function learnSelf(client: TelegramClient, answer: unknown): void {
    for (const entity of collectEntities(answer)) {
        if (!(entity instanceof Api.User) || !entity.self || entity.min) continue;
        const known = client._selfInputPeer?.userId;
        if (!known) rememberSelf(client, entity);
        else if (known.equals(entity.id)) rememberPremium(client, !!entity.premium);
    }
}

function rememberPremium(client: TelegramClient, isPremium: boolean): void {
    const hasChanged = client._premium !== undefined && client._premium !== isPremium;
    client._premium = isPremium;
    if (hasChanged) void client._renewSessions();
}
