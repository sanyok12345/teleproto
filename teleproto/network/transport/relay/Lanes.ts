import { HttpLane } from "./HttpLane";
import type { Lane, LaneOwner } from "./Lane";
import { WebSocketLane } from "./WebSocketLane";

const COMMON = 0;

export class Lanes {
    private readonly lanes = new Map<number, Lane>();

    constructor(private readonly relay: LaneOwner) {}

    get isOnePerStream(): boolean {
        return this.relay.terms.mode.endsWith("-lanes");
    }

    get ownIds(): number[] {
        return [...this.lanes.keys()].filter((id) => id !== COMMON);
    }

    get common(): Lane {
        return this.lane(COMMON);
    }

    of(streamId: number): Lane {
        return this.lane(this.isOnePerStream ? streamId : COMMON);
    }

    hasStuck(now: number): boolean {
        return [...this.lanes.values()].some((lane) => lane.isStuck(now));
    }

    close(id: number) {
        this.lanes.get(id)?.close();
        this.lanes.delete(id);
    }

    closeAll() {
        for (const id of [...this.lanes.keys()]) this.close(id);
    }

    private lane(id: number): Lane {
        const LaneClass = this.relay.terms.mode.startsWith("websocket") ? WebSocketLane : HttpLane;
        const lane = this.lanes.get(id) ?? new LaneClass(id, this.relay);
        this.lanes.set(id, lane);
        return lane;
    }
}
