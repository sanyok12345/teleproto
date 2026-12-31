import net from "node:net";
import bigInt from "big-integer";
import { Api, Logger, TcpTransport, TelegramClient, Transport } from "../../teleproto";
import type { ProxyInterface, TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { PromisedNetSockets } from "../../teleproto/extensions";
import {
    ConnectThrottle,
    ConnectionTCPAbridged,
    ConnectionTCPFull,
    MTProtoPlainSender,
    MTProtoSender,
    NetSocket,
    RequestState,
    SessionState,
    UpdateConnectionState,
    doAuthentication,
    downloadDcId,
    type Connection,
    type ConnectionBreakReason,
    type DcAddress,
    type LifecycleEvent,
    type SenderLifecycle,
    type SenderSlot,
    type SessionLease,
    type SessionOptions,
    type SessionPool,
    type SessionSlot,
    type SocketFactory,
} from "../../teleproto/network";
import type { TransportAddress, TransportStream } from "../../teleproto/network/transport";
import type { StringSession } from "../../teleproto/sessions";

class OwnTransport extends Transport {
    async connect({ host, port }: TransportAddress): Promise<TransportStream> {
        return net.connect(port, host);
    }
}

class WrappedTransport extends Transport {
    resolve(connection?: Parameters<Transport["resolve"]>[0]) {
        const route = new TcpTransport().resolve(connection);
        class Socket extends route.socket {
            async connect(...address: Parameters<InstanceType<typeof route.socket>["connect"]>) {
                return super.connect(...address);
            }
        }
        return { ...route, socket: Socket };
    }
}

class OwnConnection extends ConnectionTCPAbridged {
    written = 0;
    protected async handshake() {
        await super.handshake();
    }
    protected write(packet: Buffer) {
        this.written += packet.length;
        this.socket.write(packet);
    }
}

class TunnelSocket extends NetSocket {
    protected async openTunnel(port: number, ip: string) {
        return { socket: net.connect(port, ip) };
    }
}

class LegacySocket extends PromisedNetSockets {
    write(data: Buffer) {
        super.write(data);
    }
}

class Relayed extends TelegramClient {
    async getDC(dcId: number, downloadDC = false): Promise<DcAddress> {
        return { ...(await super.getDC(dcId, downloadDC)), ipAddress: "127.0.0.1" };
    }
    getSender(dcId: number) {
        return dcId === this.session.dcId ? Promise.resolve(this._sender!) : super.getSender(dcId);
    }
}

const proxy: ProxyInterface = { ip: "127.0.0.1", port: 1080, socksType: 5, username: "a", password: "b", timeout: 2 };
const params: TelegramClientParams = {
    connectionRetries: 5,
    reconnectRetries: 5,
    requestRetries: 5,
    retryDelay: 1000,
    timeout: 10,
    autoReconnect: true,
    floodSleepThreshold: 60,
    useIPV6: false,
    testServers: false,
    baseLogger: new Logger(),
    downloadPool: { sessions: 2, inflightPerDc: 2, download: { sessions: 6 }, upload: {}, idleTimeoutMs: 1, sessionStartupDelayMs: 1 },
    reCaptchaCallback: async (siteKey) => siteKey,
};

export function clients(session: StringSession): TelegramClient[] {
    const typed: TelegramClient<StringSession> = new TelegramClient(session, 1, "hash", { ...params, transport: new OwnTransport() });
    const relayed = new Relayed(typed.session.save(), 1, "hash", { networkSocket: LegacySocket, proxy, connection: OwnConnection });
    return [typed, relayed, new TelegramClient("name", 1, "hash", { transport: new WrappedTransport() })];
}

export async function useSender(sender: MTProtoSender) {
    const states: boolean[] = [sender.isMain, sender.isConnected(), sender.isConnecting, sender.isReconnecting, sender.userDisconnected, sender._disconnected, sender.hasPendingWork];
    const lifecycle: SenderLifecycle = sender.lifecycle;
    sender._updateCallback = () => {};
    sender._needsInitConnection = true;
    sender.setSalt(sender.state.salt);
    const waiting = sender.pending.values().map(({ msgId, request, sentAt, acknowledged }) => [msgId?.toString(), request.className, sentAt, acknowledged]);
    const request = new RequestState<Api.NearestDc>(new Api.help.GetNearestDc());
    sender.addStateToQueue(request as RequestState);
    sender.cancelRequest(request as RequestState, new Error("enough"));
    const { thisDc } = await sender.send(new Api.help.GetNearestDc());
    return { states, lifecycle, waiting, thisDc, size: sender.pending.size, readAt: sender.lastReadAt };
}

export async function useSenders(client: TelegramClient) {
    const lease: SessionLease = await client._leaseSender(4);
    const pool: SessionPool = client._network;
    const slot: SessionSlot = pool.getSession(downloadDcId(4, 0));
    const sameSlot: SenderSlot = slot;
    const stop: () => void = slot.onDeath((reason) => void reason.length);
    const senders: (MTProtoSender | undefined)[] = [lease.sender, slot.sender, sameSlot.sender, await slot.ensureConnected(), (await pool.lease(4)).sender, await client.getSender(4)];
    lease.release();
    stop();
    await client.invokeWithSender(new Api.help.GetNearestDc(), senders[0]);
    await client.invokeWithSender(new Api.help.GetNearestDc(), lease);
    const own: MTProtoSender = client._makeSender(4, (dcId: number, reason?: ConnectionBreakReason) => void [dcId, reason]);
    const connection: Connection = client._createConnection(await client.getDC(4));
    return client._connectSender(own, 4, connection);
}

export async function aloneAt(client: TelegramClient, key: AuthKey) {
    const connection = new ConnectionTCPFull({ ip: "127.0.0.1", port: 443, dcId: 2, loggers: client.logger, socket: PromisedNetSockets as SocketFactory });
    const options: SessionOptions = {
        logger: client.logger,
        dcId: 2,
        client,
        isMainSender: true,
        retries: 1,
        connectTimeout: null,
        nextConnection: () => connection.clone(),
        authKeyCallback: async (made, dcId) => void [made?.getKey(), dcId],
        updateCallback: (_client, update) => void (update instanceof UpdateConnectionState ? update.state : update.className),
        lifecycleCallback: (event: LifecycleEvent) => void event,
    };
    const sender = new MTProtoSender(key, options);
    const isNew: boolean = await sender.connect(connection, false);
    const { authKey } = await doAuthentication(new MTProtoPlainSender(new Relay(connection), client.logger), client.logger);
    const numbers = new SessionState(authKey, client.logger);
    const msgId: bigInt.BigInteger = numbers.newMsgId();
    const throttle = new ConnectThrottle();
    throttle.attempt();
    return { isNew, msgId, at: throttle.nextAttemptAt() };
}

class Relay extends ConnectionTCPFull {
    constructor(connection: Connection) {
        super({ ip: connection.ip, port: connection.port, dcId: connection.dcId, loggers: connection.log, socket: TunnelSocket });
    }
}
