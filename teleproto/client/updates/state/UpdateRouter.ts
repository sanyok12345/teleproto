import { collectEntities, type EntityMap } from "../../../peers/entityMap";
import { Api } from "../../../tl";
import type { AccountBox, BoxLog } from "./AccountBox";
import type { ChannelBoxes } from "./ChannelBoxes";
import { channelIdOf, requestChannelId } from "./channelIds";
import type { ReceivedUpdate, UpdateOrigin } from "./UpdateEnvelope";
import { hasQts, isChannelPtsUpdate, isCommonPtsUpdate, isSequenced, type PtsUpdate } from "./updateKinds";

function received(update: Api.TypeUpdate, peers: EntityMap, origin: UpdateOrigin): ReceivedUpdate {
    return { update, peers, missed: false, noDispatch: origin.noDispatch === true };
}

export class UpdateRouter {
    constructor(
        private readonly account: AccountBox,
        private readonly channels: ChannelBoxes,
        private readonly now: () => number,
        private readonly log?: BoxLog
    ) {}

    route(input: Api.TypeUpdate | Api.TypeUpdates, origin: UpdateOrigin): ReceivedUpdate[] {
        if (input instanceof Api.Updates || input instanceof Api.UpdatesCombined) return this.openContainer(input, origin);
        if (input instanceof Api.UpdateShort) return this.feed(input.update, new Map(), origin);
        if (input instanceof Api.UpdateShortSentMessage) return this.confirmSent(input, origin);
        if (input instanceof Api.UpdatesTooLong) {
            this.log?.info("Received updatesTooLong, fetching difference");
            this.account.fallBehind();
            this.account.requestDifference();
            return [];
        }
        return this.feed(input as Api.TypeUpdate, new Map(), origin);
    }

    routeMissed(updates: Api.TypeUpdate[], peers: EntityMap): ReceivedUpdate[] {
        const { behindSince } = this.account;
        const items: ReceivedUpdate[] = [];
        for (const update of updates) {
            const item = { update, peers, missed: true, noDispatch: false };
            if (update instanceof Api.UpdateChannelTooLong) this.announceChannel(update, behindSince);
            else if (isChannelPtsUpdate(update)) items.push(...this.offerToChannel(update, item, behindSince));
            else items.push(item);
        }
        return items;
    }

    applyOwn(pts: number, count: number, channelId?: string, item?: ReceivedUpdate): ReceivedUpdate[] {
        if (!channelId) return this.account.pts.offer(pts, count, item, this.now());
        this.channels.meetChannel(channelId, pts - count, this.account.cutOffSince);
        return this.channels.offerToChannel(channelId, pts, count, item);
    }

    private openContainer(container: Api.Updates | Api.UpdatesCombined, origin: UpdateOrigin): ReceivedUpdate[] {
        const { seq, date } = container;
        const seqStart = container instanceof Api.UpdatesCombined ? container.seqStart : seq;
        if (seqStart < 0 || seq < 0 || (seq !== 0 && seq < seqStart)) {
            this.log?.warn(`Invalid seq ${seqStart}..${seq}, fetching difference`);
            this.account.requestDifference();
            return [];
        }
        const peers = collectEntities(container.users, container.chats);
        const items: ReceivedUpdate[] = [];
        const ordered: ReceivedUpdate[] = [];
        for (const update of container.updates) {
            if (isSequenced(update)) items.push(...this.feed(update, peers, origin));
            else if (!(update instanceof Api.UpdatePtsChanged)) ordered.push(received(update, peers, origin));
        }
        const now = this.now();
        items.push(...this.account.containers.offer({ seqStart, seq, date, receivedAt: now, items: ordered }, now));
        return items;
    }

    private feed(update: Api.TypeUpdate, peers: EntityMap, origin: UpdateOrigin): ReceivedUpdate[] {
        if (update instanceof Api.UpdatePtsChanged) return [];
        const item = received(update, peers, origin);
        if (!this.account.isKnown) return [item];
        if (update instanceof Api.UpdateChannelTooLong) {
            this.channelTooLong(update);
            return [];
        }
        if (isCommonPtsUpdate(update)) return this.account.pts.offer(update.pts, update.ptsCount, item, this.now());
        if (isChannelPtsUpdate(update)) return this.offerToChannel(update, item, this.account.cutOffSince);
        if (hasQts(update)) return this.account.qts.offer(update.qts, 1, item, this.now());
        return [item];
    }

    private offerToChannel(update: PtsUpdate, item: ReceivedUpdate, missedSince?: number): ReceivedUpdate[] {
        const channelId = channelIdOf(update);
        const { pts, ptsCount } = update;
        if (!channelId || !pts) return [item];
        this.channels.meetChannel(channelId, pts - ptsCount, missedSince);
        return this.channels.offerToChannel(channelId, pts, ptsCount, item);
    }

    private announceChannel({ channelId, pts }: Api.UpdateChannelTooLong, missedSince?: number): void {
        const id = channelId.toString();
        this.channels.meetChannel(id, pts, missedSince);
        this.channels.announceChannel(id, pts);
    }

    private channelTooLong(update: Api.UpdateChannelTooLong): void {
        if (this.channels.channelPts(update.channelId.toString()) === undefined) this.account.requestDifference();
        else this.announceChannel(update);
    }

    private confirmSent(update: Api.UpdateShortSentMessage, { request }: UpdateOrigin): ReceivedUpdate[] {
        if (request === undefined) {
            this.log?.warn("updateShortSentMessage arrived outside of a request result, fetching difference");
            this.account.requestDifference();
            return [];
        }
        const item = received(update as unknown as Api.TypeUpdate, new Map(), { noDispatch: true });
        return this.applyOwn(update.pts, update.ptsCount, requestChannelId(request), item);
    }
}
