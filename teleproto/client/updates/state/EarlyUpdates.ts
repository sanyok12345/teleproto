import type { Api } from "../../../tl";
import type { UpdateState } from "./AccountBox";
import type { UpdateOrigin } from "./UpdateEnvelope";
import { hasQts, isCommonPtsUpdate, updatesOf } from "./updateKinds";

const MAX_WAITING = 20_000;

type EarlyUpdate = [input: Api.TypeUpdate | Api.TypeUpdates, origin: UpdateOrigin];

export class EarlyUpdates {
    private readonly waiting: EarlyUpdate[] = [];

    add(input: Api.TypeUpdate | Api.TypeUpdates, origin: UpdateOrigin): void {
        this.waiting.push([input, origin]);
        if (this.waiting.length > MAX_WAITING) this.waiting.splice(0, MAX_WAITING / 2);
    }

    positionBefore(state: UpdateState): UpdateState {
        let { pts, qts } = state;
        for (const update of this.waiting.flatMap(([input]) => updatesOf(input))) {
            if (isCommonPtsUpdate(update)) pts = Math.min(pts, update.pts - update.ptsCount);
            else if (hasQts(update)) qts = Math.min(qts, update.qts - 1);
        }
        return { ...state, pts, qts };
    }

    takeAll(): EarlyUpdate[] {
        return this.waiting.splice(0);
    }
}
