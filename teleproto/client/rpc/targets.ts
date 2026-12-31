import type { Api } from "../../tl";
import type { TransferKind } from "../files/FileTransfers";
import type { TelegramClient } from "../TelegramClient";
import { innerRequest } from "../updates/state/channelIds";
import type { Call, RequestTarget } from "./Call";

export const NOT_CONNECTED = "Cannot send requests while disconnected. Please connect first.";

export function isRunning({ _sender, _switching }: TelegramClient): boolean {
    return _sender ? !_sender.userDisconnected : _switching !== undefined;
}

function transferKindOf(request: Api.AnyRequest): TransferKind | undefined {
    const { className } = innerRequest(request);
    if (!className.startsWith("upload.")) return undefined;
    if (className === "upload.GetCdnFile") return "cdn";
    return className.startsWith("upload.Save") ? "upload" : "download";
}

function isForHome({ client, dcId }: Call): boolean {
    return !dcId || dcId === client.session.dcId;
}

function survivesStop({ client, stops, main, dcId }: Call): boolean {
    return client._stops === stops || (client._sender === main && (!dcId || isRunning(client)));
}

export function moveToWaitFor(call: Call): Promise<unknown> | undefined {
    const { _sender, _switching, _mainConnection } = call.client;
    if (!_switching || _sender || call.ownTarget || !isForHome(call)) return undefined;
    return _mainConnection.nextSession(_switching);
}

export function chooseTarget(call: Call): RequestTarget {
    const { client, request, ownTarget, dcId } = call;
    if (ownTarget) return ownTarget;
    if (!survivesStop(call)) throw new Error(NOT_CONNECTED);
    const isUp = isRunning(client);
    const kind = transferKindOf(request);
    if (kind && (dcId || isUp)) return client._files.slot(kind, dcId ?? client.session.dcId);
    if (dcId && !(isUp && isForHome(call))) return client._network.getSession(dcId);
    if (!client._sender) throw new Error(NOT_CONNECTED);
    return (call.main = client._sender);
}
