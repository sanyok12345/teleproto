export class SilenceTimer {
    private timer?: ReturnType<typeof setTimeout>;
    private waiting = 0;

    constructor(
        private readonly limitMs: number,
        private readonly onSilence: () => void
    ) {}

    async watch<T>(answer: Promise<T>): Promise<T> {
        if (this.waiting++ === 0) this.restart();
        try {
            return await answer;
        } finally {
            this.waiting--;
            this.restart();
        }
    }

    private restart() {
        clearTimeout(this.timer);
        if (this.waiting > 0) this.timer = setTimeout(this.onSilence, this.limitMs);
    }
}
