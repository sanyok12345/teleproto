import { MTProtoSender } from "../../compat/network/MTProtoSender";
import type { Connection } from "../../network/connection/Connection";
import { isTestDcAddress, type DcAddress } from "../../network/dc/addresses/builtInAddresses";
import { DcRoute, type RouteOptions } from "../../network/dc/addresses/DcRoute";
import type { DcState } from "../../network/dc/pool/DcState";
import type { SessionOptions } from "../../network/session/SessionOptions";
import { UpdateConnectionState } from "../../network/session/UpdateConnectionState";
import { mtproxyConnection, readProxySecret } from "../../network/transport/MTProxyTransport";
import type { TelegramBaseClient } from "../TelegramBaseClient";

const askedAddresses = new WeakMap<Connection, DcAddress>();

export function askedAddressOf(connection: Connection): DcAddress | undefined {
    return askedAddresses.get(connection);
}

export function createConnection(client: TelegramBaseClient, address: DcAddress, dcId: number): Connection {
    const { _transport: transport, _testServers } = client;
    const { ipAddress: ip, port, secret, mediaOnly } = address;
    const needsSecret = secret && !transport.clientProxy;
    const framing = needsSecret ? mtproxyConnection(ip, port, readProxySecret(secret)) : transport.connection;
    return new framing({
        ip,
        port,
        dcId: mediaOnly ? -dcId : dcId,
        loggers: client._log,
        socket: transport.socket,
        keepAliveInterval: client._keepAliveInterval,
        testServers: isTestDcAddress(ip) ?? _testServers,
        serverTime: () => client._serverClock.at(performance.now()),
    });
}

export function knownAddress({ _addresses }: TelegramBaseClient, dcId: number, isMedia: boolean): DcAddress | undefined {
    return _addresses.lookup(dcId, isMedia) ?? _addresses.seed(dcId);
}

export async function ownAddress(client: TelegramBaseClient, dcId: number, isMedia: boolean): Promise<DcAddress | undefined> {
    const address = await client.getDC(dcId, isMedia);
    const known = knownAddress(client, dcId, isMedia);
    const isKnown = known?.ipAddress === address.ipAddress && known.port === address.port;
    return isKnown ? undefined : { ...address, id: dcId };
}

export function routeTo(client: TelegramBaseClient, dcId: number, options?: RouteOptions): DcRoute {
    const { clientProxy, tunnel } = client._transport;
    const create = (address: DcAddress) => {
        const connection = client._createConnection(address);
        askedAddresses.set(connection, address);
        return connection;
    };
    return new DcRoute(dcId, client._addresses, { isProxied: !!tunnel, hidesAddress: !!clientProxy, create }, options);
}

export function makeSession(client: TelegramBaseClient, dc: DcState, options: Partial<SessionOptions>): MTProtoSender {
    return new MTProtoSender(dc.authKey, {
        client,
        logger: client._log,
        dcId: dc.dcId,
        dcenter: dc,
        clock: client._serverClock,
        isMainSender: false,
        isHome: () => dc.dcId === client.session.dcId,
        retries: client._connectionRetries,
        reconnectRetries: client._reconnectRetries,
        autoReconnect: client._autoReconnect,
        connectTimeout: client._timeout,
        securityChecks: client._securityChecks,
        authKeyCallback: (key, dcId) => client._authKeyCallback(key, dcId),
        updateCallback: (_client, update) => void (update instanceof UpdateConnectionState || client.updateManager.receive(update)),
        onUnreadable: () => client._updateMissed(),
        ...options,
    });
}
