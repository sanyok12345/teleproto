import { withTimeout } from "../../../extensions/withTimeout";
import { Api } from "../../../tl";
import type { MTProtoSession } from "../../session/MTProtoSession";
import { SessionReplacedError } from "../../session/SessionStopped";
import type { DcAddress } from "../addresses/builtInAddresses";
import type { DcState } from "../pool/DcState";
import type { PoolClient } from "../pool/PoolClient";

const DC_IDS = [1, 2, 3, 4, 5];
const TIMEOUT_MS = 10_000;

export class KeyDestruction {
    private readonly dcs: DcState[];
    private readonly sessions = new Set<MTProtoSession>();

    constructor(
        private readonly client: Pick<PoolClient, "_dcenters" | "_makeSession" | "_ownAddress" | "_route" | "_log">,
        private readonly home?: DcAddress
    ) {
        this.dcs = DC_IDS.map((dcId) => client._dcenters.get(dcId)).filter(({ authKey }) => authKey.getKey());
    }

    async run(): Promise<void> {
        await Promise.all(this.dcs.map((dc) => this.destroy(dc)));
    }

    stop() {
        for (const session of this.sessions) void session.disconnect(new SessionReplacedError("The client is destroyed"));
    }

    private async destroy(dc: DcState) {
        const { client } = this;
        const session = client._makeSession(dc, { purpose: "logout", autoReconnect: true });
        this.sessions.add(session);
        this.connect(session, dc.dcId).catch(() => {});
        try {
            await withTimeout(session.send(new Api.DestroyAuthKey()), TIMEOUT_MS, `dc ${dc.dcId} did not confirm that it has forgotten its key`);
        } catch (error) {
            const isExpected = error instanceof SessionReplacedError;
            if (!isExpected) client._log.warn(String(error));
        } finally {
            await session.disconnect();
        }
    }

    private async connect(session: MTProtoSession, dcId: number) {
        const wanted = await this.client._ownAddress(dcId);
        const route = this.client._route(dcId, { saved: () => this.home, wanted: () => wanted });
        if (!session.userDisconnected) await session.connect(route);
    }
}
