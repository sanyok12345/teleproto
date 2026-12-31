import { collectEntities } from "../../../peers/entityMap";
import { Api } from "../../../tl";
import type { AccountBox, BoxLog, DifferenceRequest, UpdateState } from "./AccountBox";
import { onlyUpdateAfter, ownMessageIds, updatesOfDifference } from "./difference";
import type { Outbox } from "./Outbox";
import type { UpdateEnvelope } from "./UpdateEnvelope";
import type { UpdateRouter } from "./UpdateRouter";

export interface DifferenceResult {
    updates: UpdateEnvelope[];
    next?: DifferenceRequest;
}

export class MissedUpdates {
    constructor(
        private readonly account: AccountBox,
        private readonly router: UpdateRouter,
        private readonly outbox: Outbox,
        private readonly log?: BoxLog
    ) {}

    apply(diff: Api.updates.TypeDifference): DifferenceResult {
        const { account } = this;
        if (!account.isFetching) return { updates: [] };
        if (diff instanceof Api.updates.DifferenceEmpty) {
            account.containers.set(diff);
            account.containers.dropAhead();
            return { updates: [] };
        }
        if (diff instanceof Api.updates.DifferenceTooLong) {
            this.log?.warn("updates.getDifference returned differenceTooLong, some updates are skipped");
            const updates = this.skipTo({ ...account.state, pts: diff.pts });
            return { updates, next: account.differenceRequest };
        }
        const missed = updatesOfDifference(diff, ownMessageIds(account.pts.held));
        const updates = this.outbox.emit(this.router.routeMissed(missed, collectEntities(diff.users, diff.chats)));
        const isLast = diff instanceof Api.updates.Difference;
        const hasMoved = account.moveTo(isLast ? diff.state : diff.intermediateState);
        return { updates, next: !isLast && hasMoved ? account.differenceRequest : undefined };
    }

    skipTo(state: UpdateState): UpdateEnvelope[] {
        const previousPts = this.account.state.pts;
        this.account.moveTo(state);
        return this.outbox.emitGap({ previousPts, pts: state.pts, recovered: 0, complete: false });
    }

    repair(pts: number, diff: Api.updates.TypeDifference, now: number): UpdateEnvelope[] {
        const { isKnown, isFetching, pts: sequence } = this.account;
        const update = onlyUpdateAfter(pts, diff);
        if (!isKnown || isFetching || sequence.pts !== pts || !update) return [];
        this.log?.debug(`Repaired a single pts gap at ${pts + 1}`);
        const { users, chats } = diff as Api.updates.Difference;
        const item = { update, peers: collectEntities(users, chats), missed: true, noDispatch: false };
        return this.outbox.emit(sequence.offer(pts + 1, 1, item, now));
    }
}
