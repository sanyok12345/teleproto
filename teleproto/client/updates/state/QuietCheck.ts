import { Api } from "../../../tl";
import type { AccountHost } from "../UpdatesHost";
import type { AccountDifference } from "./AccountDifference";

const CHECK_AFTER_MS = 300_000;
const CHECK_JITTER_MS = 60_000;

export class QuietCheck {
    lastUpdateTime = 0;
    isQuiet = false;
    private checkAfterMs = 0;

    constructor(
        private readonly host: AccountHost,
        private readonly difference: AccountDifference
    ) {}

    end(): void {
        this.lastUpdateTime = Date.now();
        this.isQuiet = false;
    }

    isDue(): boolean {
        const { box, client } = this.host;
        if (!box.state && !client.updates.authorizationError) return false;
        this.checkAfterMs ||= CHECK_AFTER_MS + Math.random() * CHECK_JITTER_MS;
        return Math.abs(Date.now() - this.lastUpdateTime) > this.checkAfterMs;
    }

    async run(): Promise<void> {
        const { host, difference } = this;
        if (!this.isDue() || host.box.differenceRunning) return;
        this.checkAfterMs = 0;
        this.lastUpdateTime = Date.now();
        this.isQuiet = true;
        try {
            const server = await host.ask(new Api.updates.GetState());
            const local = host.box.state;
            const hasMoved = !local || server.pts > local.pts || server.qts > local.qts || server.seq > local.seq;
            if (!hasMoved) return;
            host.client._log.debug("Server state moved during a quiet period, fetching difference");
        } catch (error) {
            if (host.client.updates._suspendAuthorization(error)) return;
        }
        await difference.fetchNow();
    }
}
