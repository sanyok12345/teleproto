import { timers } from "../platform";

export class Alarm {
    private at = Infinity;
    private cancel = () => {};

    constructor(
        private readonly ring: (lateMs: number) => void,
        private readonly keepsAlive = false
    ) {}

    ringBy(time: number) {
        const at = Math.max(time, performance.now());
        if (at >= this.at) return;
        this.cancel();
        this.at = at;
        this.cancel = timers.at(at, () => this.fire(at), this.keepsAlive);
    }

    stop() {
        this.cancel();
        this.at = Infinity;
    }

    private fire(at: number) {
        this.at = Infinity;
        this.ring(Math.max(0, performance.now() - at));
    }
}
