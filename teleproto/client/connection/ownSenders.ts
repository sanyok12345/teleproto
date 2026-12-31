import type { MTProtoSender, SenderTempBinding } from "../../compat/network/MTProtoSender";
import type { AuthKey } from "../../crypto/AuthKey";
import type { Connection } from "../../network/connection/Connection";
import { DcState } from "../../network/dc/pool/DcState";
import type { ConnectionBreakReason } from "../../network/session/SessionStopped";
import type { Api } from "../../tl";
import type { TelegramBaseClient } from "../TelegramBaseClient";
import type { TelegramClient } from "../TelegramClient";

export interface OwnSenderParams {
    readonly dcId: number;
    readonly authKey?: AuthKey;
    readonly tempBinding?: SenderTempBinding;
    readonly autoReconnect: boolean;
    readonly isForFiles: boolean;
    onBreak(dcId: number, reason?: ConnectionBreakReason): void;
}

export function makeOwnSender(client: TelegramBaseClient, params: OwnSenderParams): MTProtoSender {
    const { dcId, authKey, tempBinding, autoReconnect, isForFiles, onBreak } = params;
    const dc = client._dcenters.get(dcId);
    const permanent = tempBinding?.permAuthKey ?? authKey;
    const hasOtherKey = permanent && permanent !== dc.authKey;
    return client._makeSession(hasOtherKey ? new DcState(dcId, permanent) : dc, {
        purpose: isForFiles ? "download" : "requests",
        autoReconnect: autoReconnect && client._autoReconnect,
        prefersTemporaryKeys: !!tempBinding,
        onConnectionBreak: onBreak,
    });
}

export async function connectOwnSender(
    client: TelegramClient,
    sender: MTProtoSender,
    dcId: number,
    connection: Connection | undefined,
    isForFiles: boolean
): Promise<MTProtoSender> {
    const { cdnKeys, logins } = client._network;
    const dc = client._dcenters.get(dcId);
    const isCdn = client._addresses.isCdn(dcId);
    const ask = <R extends Api.AnyRequest>(request: R) => client.invokeWithSender(request, sender);
    try {
        if (isCdn) cdnKeys.prepare(dc);
        const isMedia = isForFiles && !!dc.authKey.getKey();
        const wanted = connection || isCdn ? undefined : await client._ownAddress(dcId, isMedia);
        if (sender.userDisconnected) throw new Error("Connection attempt cancelled");
        await sender.connect(connection ?? client._route(dcId, { isMedia, wanted: () => wanted }));
        if (dcId !== client.session.dcId && !isCdn) await dc.authorize(() => logins.move(dc, ask));
        return sender;
    } catch (error) {
        await sender.disconnect().catch(() => {});
        throw error;
    }
}
