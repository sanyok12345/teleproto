import type { AuthKey } from "../../crypto/AuthKey";
import { DC_PORT, isTestDcAddress, type DcAddress } from "../../network/dc/addresses/builtInAddresses";
import { SessionReplacedError } from "../../network/session/SessionStopped";
import type { TelegramBaseClient } from "../TelegramBaseClient";
import { askedAddressOf } from "./sessions";

const FIRST_DC_ID = 2;

export async function openSavedSession(client: TelegramBaseClient): Promise<void> {
    const { session, _addresses, _dcenters, _testServers } = client;
    await session.load();
    await _dcenters.restoreKeys();
    client._connectionState.restore();
    session.testServers = _testServers;
    if (session.serverAddress) return goOnFrom(session.serverAddress, client);
    const { ipAddress, port } = _addresses.resolve(FIRST_DC_ID);
    session.setDC(FIRST_DC_ID, ipAddress, port);
}

function goOnFrom(address: string, client: TelegramBaseClient) {
    const { session, _addresses, _transport } = client;
    warnOfOtherServers(address, client);
    const isWebHost = address.endsWith(".web.telegram.org");
    if (!isWebHost) client._useIPV6 = address.includes(":");
    if (isWebHost === !!_transport.webSocket) return;
    const seed = _addresses.seed(session.dcId, client._useIPV6);
    if (seed) session.setDC(session.dcId, seed.ipAddress, seed.port);
}

function warnOfOtherServers(address: string, { _testServers, _log }: TelegramBaseClient) {
    const isTest = isTestDcAddress(address);
    if (isTest === undefined || isTest === _testServers) return;
    _log.warn(
        `testServers mismatch: client constructed with testServers=${_testServers}, ` +
            `but the session's saved address (${address}) looks like ` +
            `${isTest ? "test" : "production"}. Sessions are not portable between ` +
            `environments — use a separate session for each.`
    );
}

export function savedAddress({ session }: TelegramBaseClient): DcAddress | undefined {
    const { dcId, serverAddress, port } = session;
    return serverAddress ? { id: dcId, ipAddress: serverAddress, port: port || DC_PORT } : undefined;
}

export function saveMainAddress(client: TelegramBaseClient): boolean {
    const { session, _addresses, _log, _sender, _transport } = client;
    const saved = savedAddress(client);
    const asked = _sender?.connection && askedAddressOf(_sender.connection);
    if (_transport.clientProxy || !saved || !asked || _sender?.dcId !== saved.id) return false;
    const { ipAddress, port } = asked;
    const isSaved = ipAddress === saved.ipAddress && port === saved.port;
    if (isSaved || _addresses.needsSecret({ ipAddress, port })) return false;
    _log.info(`Switching dc ${saved.id} to ${ipAddress}:${port}`);
    try {
        session.setDC(saved.id, ipAddress, port);
    } catch (error) {
        _log.warn(`Failed to save the address of dc ${saved.id}: ${error}`);
    }
    return true;
}

export async function keepKey(client: TelegramBaseClient, key: AuthKey | undefined, dcId: number): Promise<void> {
    const { session, _addresses, _dcenters, _network } = client;
    if (_addresses.isCdn(dcId)) return;
    const isHome = dcId === session.dcId;
    if (key && !isHome) return _dcenters.get(dcId).unauthorize();
    if (!key && isHome) _network.endSessionsAt(dcId, new SessionReplacedError(`The key of dc ${dcId} is lost`));
    session.setAuthKey(key, dcId);
    await session.save();
}
