import { UpdateConnectionState } from "../../../network";
import { UpdateGap } from "../state/UpdateGap";

const MAX_WAIT_MS = 10_000;

export class FirstHandlerWait {
    private kept?: unknown[] = [];
    private timer?: ReturnType<typeof setTimeout>;

    keep(update: unknown, isEarly = false): boolean {
        const { kept } = this;
        if (!kept || update instanceof UpdateConnectionState) return false;
        const isMissed = update instanceof UpdateGap || (update as { missed?: boolean } | undefined)?.missed === true;
        if (!isMissed && !isEarly && !kept.length) return false;
        kept.push(update);
        this.timer ??= setTimeout(() => this.end(), MAX_WAIT_MS);
        this.timer.unref?.();
        return true;
    }

    end(): unknown[] {
        const kept = this.kept ?? [];
        this.kept = undefined;
        clearTimeout(this.timer);
        return kept;
    }
}
