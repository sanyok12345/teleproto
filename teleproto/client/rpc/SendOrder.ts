import type { RequestState } from "../../network/session/requests/RequestState";

const MAX_UNANSWERED = 10;

class Chain {
    first?: Place;
    last?: Place;
    unanswered = 0;
    round = 1;
    held?: TurnInChains;
}

class Place {
    round = 0;
    earlier?: Place;
    later?: Place;

    constructor(
        readonly chain: Chain,
        readonly turn: TurnInChains
    ) {
        this.earlier = chain.last;
        if (this.earlier) this.earlier.later = this;
        else chain.first = this;
        chain.last = this;
    }

    get mayFollow(): boolean {
        return !this.earlier || this.earlier.round === this.chain.round;
    }

    remove() {
        const { chain, earlier, later } = this;
        if (earlier) earlier.later = later;
        else chain.first = later;
        if (later) later.earlier = earlier;
        else chain.last = earlier;
    }
}

export interface Turn {
    whenTaken(send: () => void): void;
    giveBack(): void;
    leave(): void;
}

const FREE: Turn = { whenTaken: (send) => send(), giveBack() {}, leave() {} };

class TurnInChains implements Turn {
    private readonly places: Place[];
    private isTaken = false;
    private send?: () => void;

    constructor(
        private readonly state: RequestState,
        chains: Chain[],
        private readonly onLeave: () => void
    ) {
        this.places = chains.map((chain) => new Place(chain, this));
    }

    whenTaken(send: () => void) {
        this.send = send;
        if (this.isTaken) send();
        else this.take();
    }

    giveBack() {
        for (const turn of this.release(true)) turn.take();
    }

    leave() {
        if (!this.places.length) return;
        this.send = undefined;
        const waiting = this.release(false);
        for (const place of this.places.splice(0)) {
            if (place.later) waiting.push(place.later.turn);
            place.remove();
        }
        this.state.follows = [];
        this.onLeave();
        for (const turn of waiting) turn.take();
    }

    private take() {
        if (this.isTaken || !this.places.every(({ mayFollow }) => mayFollow)) return;
        const full = this.places.find(({ chain }) => chain.unanswered >= MAX_UNANSWERED);
        if (full) return void (full.chain.held = this);
        this.isTaken = true;
        this.state.follows = this.places.flatMap(({ earlier }) => earlier?.turn.state ?? []);
        for (const place of this.places) {
            place.chain.unanswered++;
            place.round = place.chain.round;
        }
        this.send?.();
        for (const { later } of this.places) later?.turn.take();
    }

    private release(isRefused: boolean): TurnInChains[] {
        const waiting: TurnInChains[] = [];
        for (const { chain, round } of this.places) {
            if (this.isTaken) chain.unanswered--;
            if (this.isTaken && isRefused) chain.round = Math.max(chain.round, round + 1);
            for (const turn of [chain.held, chain.first?.turn]) if (turn && turn !== this) waiting.push(turn);
            chain.held = undefined;
        }
        this.isTaken = false;
        return waiting;
    }
}

export class SendOrder {
    private readonly chains = new Map<string, Chain>();

    join(state: RequestState, names: string[]): Turn {
        if (!names.length) return FREE;
        const chains = names.map((name) => this.chain(name));
        return new TurnInChains(state, chains, () => {
            for (const [index, name] of names.entries()) if (!chains[index].first) this.chains.delete(name);
        });
    }

    private chain(name: string): Chain {
        let chain = this.chains.get(name);
        if (!chain) this.chains.set(name, (chain = new Chain()));
        return chain;
    }
}
