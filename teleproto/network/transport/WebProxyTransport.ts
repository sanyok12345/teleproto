import type { Connection } from "../connection/Connection";
import { mtproxyConnection, parseProxySecret } from "./MTProxyTransport";
import { readRelayOptions, type WebProxyOptions } from "./relay/relayOptions";
import { RelayPauses } from "./relay/RelayPauses";
import { RelaySession } from "./relay/RelaySession";
import { RelaySocket } from "./relay/RelaySocket";
import type { SocketFactory } from "./socket/types";
import { Transport, ownFraming, type ResolvedTransport } from "./Transport";

export type { WebProxyOptions, WebProxyWebSocket } from "./relay/relayOptions";

const IDLE_MS = 20_000;

interface RelayRoute {
    socket: SocketFactory;
    host: string;
    secret: string;
    release(): Promise<void>;
}

export function createWebProxySocket(options: WebProxyOptions, idleMs = 0): RelayRoute {
    const relay = readRelayOptions(options);
    const pauses = new RelayPauses();
    let session: RelaySession | undefined;
    const currentSession = () => (session = session && !session.isOver ? session : new RelaySession(relay, pauses, idleMs));
    class WebProxySocket extends RelaySocket {
        constructor() {
            super(currentSession);
        }
    }
    const release = async () => {
        pauses.reset();
        await session?.close();
    };
    return { socket: WebProxySocket, host: relay.host, secret: relay.secret, release };
}

/** Connects to Telegram through a WEB relay. Experimental. */
export class WebProxyTransport extends Transport {
    constructor(readonly options: WebProxyOptions) {
        super();
    }

    resolve(connection?: typeof Connection): ResolvedTransport {
        const { socket, host, secret, release } = createWebProxySocket(this.options, IDLE_MS);
        return {
            connection: ownFraming("WebProxyTransport", mtproxyConnection(host, 443, parseProxySecret(secret)), connection),
            socket,
            clientProxy: { address: host, port: 443 },
            tunnel: true,
            release,
        };
    }
}
